import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installPdfBridge, uninstallPdfBridge } from "../src/modules/pdfBridge";

class ReaderWindow extends EventTarget {
  // Node 22 移除捕获监听时只识别对象写法。浏览器也接受布尔值。
  override removeEventListener(...[type, listener, options]: Parameters<EventTarget["removeEventListener"]>) {
    super.removeEventListener(type, listener, typeof options === "boolean" ? { capture: options } : options);
  }
}

// 用独立 JS 上下文执行阅读器实际收到的脚本，也能发现误写进字符串的 TS 语法。
function openReader(isMac = false) {
  const classes = new Set<string>();
  let style: { remove: () => void } | undefined;
  const document = {
    documentElement: { classList: {
      toggle: (name: string, on: boolean) => on ? classes.add(name) : classes.delete(name),
      remove: (name: string) => classes.delete(name),
    } },
    head: { append: (node: typeof style) => { style = node; } },
    getElementById: () => style,
    createElement: () => ({ remove: () => { style = undefined; } }),
  };
  const manager = {
    addAnnotation: vi.fn((annotation) => annotation),
    updateAnnotations: vi.fn(),
  };
  const state = {
    primaryViewSelectionPopup: { annotation: { text: "left" } },
    secondaryViewSelectionPopup: { annotation: { text: "right" } },
    selectedAnnotationIDs: ["before"],
    annotations: [{ id: "before", type: "highlight" }],
  };
  const native = { _state: state, _annotationManager: manager, _lastView: {}, setSelectedAnnotations: vi.fn() };
  const ui = Object.assign(new ReaderWindow(), {
    document,
    eval: (script: string) => runInNewContext(script, { document, window: { _reader: native } }),
  });
  const page = Object.assign(new ReaderWindow(), { document: {} });
  const reader = { _iframeWindow: ui, _internalReader: { _primaryView: { _iframeWindow: page } } };
  vi.stubGlobal("Zotero", { isMac, Reader: { _readers: [reader] } });
  installPdfBridge();
  return { ui, page, classes, manager, state, hasStyle: () => !!style };
}

function send(target: EventTarget, type: string, fields: Record<string, unknown> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

function clickColor(ui: EventTarget, color: string, secondary: boolean, modifiers = {}) {
  const button = {
    querySelector: () => ({ getAttribute: () => color }),
    closest: (selector: string) => secondary && selector === ".secondary-view",
  };
  return send(ui, "click", { button: 0, target: { closest: () => button }, ...modifiers });
}

afterEach(() => {
  uninstallPdfBridge();
  vi.unstubAllGlobals();
});

describe("PDF selection popup", () => {
  it.each([false, true])("uses the clicked view, swatch and modifier (macOS=%s)", (isMac) => {
    const { ui, page, manager } = openReader(isMac);
    const key = isMac ? "Meta" : "Control";
    send(page, "keydown", { key });
    expect(clickColor(ui, "#2ea8e5", true).defaultPrevented).toBe(true);
    expect(manager.addAnnotation).toHaveBeenLastCalledWith({ text: "right", color: "#2ea8e5", type: "underline" });
    send(ui, "keyup", { key });
    clickColor(ui, "#ffd400", false, isMac ? { metaKey: true } : { ctrlKey: true });
    expect(manager.addAnnotation).toHaveBeenLastCalledWith({ text: "left", color: "#ffd400", type: "highlight" });
    expect(manager.addAnnotation).toHaveBeenCalledTimes(2);
    expect(manager.updateAnnotations).not.toHaveBeenCalled();
  });

  it("resets the palette on release, blur and disable", () => {
    const { ui, page, classes, manager, hasStyle } = openReader();
    send(page, "keydown", { key: "Control" });
    expect(classes.has("color-keys-ctrl")).toBe(true);
    send(ui, "keyup", { key: "Control" });
    expect(classes.has("color-keys-ctrl")).toBe(false);
    send(ui, "pointermove", { ctrlKey: true });
    expect(classes.has("color-keys-ctrl")).toBe(true);
    send(ui, "blur");
    expect(classes.has("color-keys-ctrl")).toBe(false);
    uninstallPdfBridge();
    expect(hasStyle()).toBe(false);
    expect(clickColor(ui, "#ff6666", false).defaultPrevented).toBe(false);
    expect(manager.addAnnotation).not.toHaveBeenCalled();
  });

  it("executes the shortcut in the reader when an annotation is selected", () => {
    const { page, manager } = openReader();
    const event = send(page, "keydown", { key: "r", code: "KeyR", altKey: true });
    expect(event.defaultPrevented).toBe(true);
    expect(manager.updateAnnotations).toHaveBeenCalledWith([{ id: "before", type: "underline", color: "#ff6666" }]);
  });
});
