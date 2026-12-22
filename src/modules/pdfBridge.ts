/**
 * PDF 阅读器桥接。
 *
 * 快捷键（pdfKeymap.ts）：
 * - Alt+字母      → 下划线颜色
 * - Ctrl+Alt+字母 → 高亮颜色
 * - 焦点在侧栏注释输入框时同样生效（不拦截普通输入，仅拦截含 Alt 的组合）
 *
 * 选区弹窗：整行彩色 A 表示下划线，按住 Ctrl/Cmd 显示原生高亮色块。
 */

import { config } from "../../package.json";
import { diagnostics, recordError } from "./diagnostics";
import { comboFromEvent, matchCommand } from "./keymap";
import { getKeymap } from "./keymapStore";
import { resolvePdfColorCommand, type PdfAnnotationType } from "./pdfKeymap";

// 快捷键的批注色来自 Zotero.Annotations.COLORS。弹窗直接使用原生按钮的颜色。
export const ANNOTATION_COLORS: Record<string, string> = {
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
  purple: "#a28ae5",
  magenta: "#e56eee",
  orange: "#f19837",
  gray: "#aaaaaa",
};

const attachedWindows = new Map<any, Map<Document, () => void>>();
const ctrlDown = new WeakMap<object, boolean>();
let pollTimer: number | null = null;
let renderHandler: ((event: any) => void) | null = null;
const renderEvents = ["renderToolbar", "renderTextSelectionPopup"] as const;

function getReaderWindow(reader: any): any {
  try {
    return reader?._iframeWindow?.wrappedJSObject ?? reader?._iframeWindow ?? null;
  } catch {
    return null;
  }
}

function execInReader(reader: any, body: string): boolean {
  try {
    const win = getReaderWindow(reader);
    if (!win?.eval) return false;
    return !!win.eval(`(() => { ${body} })()`);
  } catch (error) {
    recordError("execInReader", error);
    return false;
  }
}

function applyColor(reader: any, type: PdfAnnotationType, colorName: string): boolean {
  const hex = ANNOTATION_COLORS[colorName];
  if (!hex) return false;
  return execInReader(
    reader,
    `
    const reader = window._reader;
    if (!reader) return false;
    const state = reader._state;
    if (!state || state.readOnly) return false;
    const manager = reader._annotationManager;
    if (!manager || manager._readOnly) return false;
    const type = ${JSON.stringify(type)};
    const hex = ${JSON.stringify(hex)};
    const annotations = (state.annotations && state.annotations.length ? state.annotations : manager._annotations) || [];
    const view = reader._lastView;
    if (!view) return false;

    // 1) 已点选的批注：类型 + 颜色一次更新（原子操作，避免被后续刷新覆盖）
    const selected = state.selectedAnnotationIDs || [];
    const selectedTargets = [];
    for (const id of selected) {
      const annotation = annotations.find((x) => x.id === id);
      if (annotation && !annotation.readOnly) selectedTargets.push(annotation);
    }
    if (selectedTargets.length) {
      const updates = selectedTargets.map((a) => {
        const update = { id: a.id, color: hex };
        if (a.type === "highlight" || a.type === "underline") update.type = type;
        return update;
      });
      manager.updateAnnotations(updates);
      if (view._onSetSelectionPopup) view._onSetSelectionPopup();
      return true;
    }

    // 2) 文本选区：新建高亮/下划线
    const ranges = view._selectionRanges;
    if (
      ranges && ranges.length &&
      !(ranges[0] && ranges[0].collapsed) &&
      typeof view._getAnnotationFromSelectionRanges === "function"
    ) {
      const annotation = view._getAnnotationFromSelectionRanges(ranges, type, hex);
      if (!annotation) return false;
      manager.addAnnotation(annotation);
      if (view._onSetSelectionPopup) view._onSetSelectionPopup();
      return true;
    }
    return false;
    `,
  );
}

function setCtrlState(reader: any, down: boolean): void {
  if (ctrlDown.get(reader) === down) return;
  const updated = execInReader(reader, `
    document.documentElement.classList.toggle("color-keys-ctrl", ${down});
    return true;
  `);
  if (updated) ctrlDown.set(reader, down);
}

// ---------------------------------------------------------------------------
// 选区弹窗
// ---------------------------------------------------------------------------

// 用字母遮罩显示原生色块，八个按钮的色值、顺序、标题和焦点均由 Zotero 管理。
const letterMask = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="14" text-anchor="middle" font-family="sans-serif" font-size="17" font-weight="600">A</text></svg>`,
);
const popupStyle = `
  .selection-popup { padding: 6px 8px; }
  .selection-popup .tool-toggle { display: none !important; }
  html:not(.color-keys-ctrl) .selection-popup .colors > .color-button svg {
    mask: url("data:image/svg+xml,${letterMask}") center / contain no-repeat;
  }
`;

function injectPopupStyle(reader: any): boolean {
  return execInReader(reader, `
    if (!document.head) return false;
    if (document.getElementById("color-keys-popup-style")) return true;
    const style = document.createElement("style");
    style.id = "color-keys-popup-style";
    style.textContent = ${JSON.stringify(popupStyle)};
    document.head.append(style);
    return true;
  `);
}

function onPopupClick(reader: any, event: MouseEvent): void {
  try {
    const button = (event.target as Element | null)?.closest?.(
      ".selection-popup .colors > button.color-button",
    );
    if (!button || event.defaultPrevented || event.button !== 0) return;
    const color = button.querySelector("svg [fill^='#']")?.getAttribute("fill");
    if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return;
    const highlight = Zotero.isMac ? event.metaKey : event.ctrlKey;
    const type: PdfAnnotationType = highlight ? "highlight" : "underline";
    const popup = button.closest(".secondary-view")
      ? "secondaryViewSelectionPopup"
      : "primaryViewSelectionPopup";
    // 使用被点击弹窗自己的选区。焦点或 _lastView 可能已移到另一分栏。
    const added = execInReader(reader, `
      const reader = window._reader;
      const state = reader?._state;
      const annotation = state?.[${JSON.stringify(popup)}]?.annotation;
      if (!annotation || state.readOnly) return false;
      return reader._annotationManager.addAnnotation({
        ...annotation, type: ${JSON.stringify(type)}, color: ${JSON.stringify(color)}
      });
    `);
    if (!added) return;
    event.preventDefault();
    event.stopPropagation();
    // 和原生点色一致，写入成功后收起选区；收起失败也不能重复创建批注。
    execInReader(reader, "window._reader.setSelectedAnnotations([]); return true;");
  } catch (error) {
    recordError("popupClick", error);
  }
}

// ---------------------------------------------------------------------------
// 清除（PDF 里"清除格式"= 删除对应类型的批注）
// ---------------------------------------------------------------------------

function clearPdfAnnotations(reader: any, mode: "text" | "highlight" | "all"): boolean {
  return execInReader(
    reader,
    `
    const reader = window._reader;
    if (!reader) return false;
    const state = reader._state;
    if (!state || state.readOnly) return false;
    const manager = reader._annotationManager;
    if (!manager || manager._readOnly) return false;
    const mode = ${JSON.stringify(mode)};
    const types = mode === "all" ? ["highlight", "underline"] : [mode === "text" ? "underline" : "highlight"];
    const annotations = (state.annotations && state.annotations.length ? state.annotations : manager._annotations) || [];
    const view = reader._lastView;
    if (!view) return false;

    const ids = new Set();
    const selected = state.selectedAnnotationIDs || [];

    // 收集参考区域：优先用选中批注的位置（这样一次能清掉同位置的其它层），其次用文本选区
    const areas = [];
    if (selected.length) {
      for (const id of selected) {
        const annotation = annotations.find((x) => x.id === id);
        if (annotation?.position?.rects) {
          areas.push({
            pageIndex: annotation.position.pageIndex,
            rects: annotation.position.rects,
          });
        }
      }
    }
    if (!areas.length) {
      const pos = typeof view.getSelectionPosition === "function" ? view.getSelectionPosition() : null;
      if (pos && pos.rects && pos.rects.length) {
        areas.push({ pageIndex: pos.pageIndex, rects: pos.rects });
      }
    }

    const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    for (const annotation of annotations) {
      if (!annotation || annotation.readOnly) continue;
      if (!types.includes(annotation.type)) continue;
      if (!annotation.position || !annotation.position.rects) continue;
      if (
        areas.some(
          (area) =>
            area.pageIndex === annotation.position.pageIndex &&
            annotation.position.rects.some((r) => area.rects.some((s) => hit(r, s))),
        )
      ) {
        ids.add(annotation.id);
      }
    }

    if (!ids.size) return false;
    try {
      manager.deleteAnnotations([...ids]);
    } catch (e) {
      return false;
    }
    if (view._onSetSelectionPopup) view._onSetSelectionPopup();
    return true;
    `,
  );
}

// ---------------------------------------------------------------------------
// 键盘
// ---------------------------------------------------------------------------

function onReaderKeyDown(reader: any, event: any): void {
  try {
    if (!event || event.defaultPrevented || event.isComposing) return;

    const accelKey = Zotero.isMac ? "Meta" : "Control";
    if (event.key === accelKey) setCtrlState(reader, true);

    const keymap = getKeymap();
    const pdfCommand = resolvePdfColorCommand(event, Zotero.isMac, keymap);
    if (pdfCommand) {
      // 注释输入框聚焦时也生效；由于组合键必含 Alt，不会干扰普通输入
      if (applyColor(reader, pdfCommand.type, pdfCommand.color)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    const combo = comboFromEvent(event, Zotero.isMac);
    if (!combo) return;
    const command = matchCommand(keymap, combo);
    if (!command) return;

    if (command.startsWith("backgroundColor.")) {
      if (applyColor(reader, "highlight", command.slice("backgroundColor.".length))) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    // 清除动作：Alt+D 删下划线，Ctrl+Alt+D 删高亮，Ctrl+Alt+Shift+D 删两者
    let mode: "text" | "highlight" | "all" | null = null;
    if (command === "actions.clearTextColor") mode = "text";
    else if (command === "actions.clearHighlight") mode = "highlight";
    else if (command === "actions.clearAll") mode = "all";
    if (!mode) return;
    if (clearPdfAnnotations(reader, mode)) {
      event.preventDefault();
      event.stopPropagation();
    }
  } catch (error) {
    recordError("readerKeyDown", error);
  }
}

function onReaderKeyUp(reader: any, event: any): void {
  try {
    const accelKey = Zotero.isMac ? "Meta" : "Control";
    if (event?.key === accelKey) setCtrlState(reader, false);
  } catch (error) {
    recordError("readerKeyUp", error);
  }
}

function attachWindow(reader: any, win: any, readerUI = false): void {
  if (!win?.addEventListener) return;
  let windows = attachedWindows.get(reader);
  if (!windows) {
    windows = new Map();
    attachedWindows.set(reader, windows);
  }
  let detach: (() => void) | undefined;
  try {
    const doc = win.document;
    if (!doc || windows.has(doc)) return;
    const removers: (() => void)[] = [];
    // 跨 iframe 只传布尔捕获参数，确保点色监听先于 React 的 click 执行。
    const listen = (type: string, listener: (event: any) => void, capture = true) => {
      win.addEventListener(type, listener, capture);
      removers.push(() => win.removeEventListener(type, listener, capture));
    };
    const isMac = Zotero.isMac;
    detach = () => {
      windows.delete(doc);
      for (const remove of removers) remove();
      if (readerUI) {
        ctrlDown.delete(reader);
        if (!win.closed && getReaderWindow(reader)?.document === doc) {
          execInReader(reader, `
            document.getElementById("color-keys-popup-style")?.remove();
            document.documentElement.classList.remove("color-keys-ctrl");
            return true;
          `);
        }
      }
    };
    if (readerUI && !injectPopupStyle(reader)) return;
    listen("pagehide", detach, false);
    listen("keydown", (event) => onReaderKeyDown(reader, event));
    listen("keyup", (event) => onReaderKeyUp(reader, event));
    // 进入阅读器之前已按住修饰键，或者切到别的窗口松开，也要反映实际状态。
    listen("pointermove", (event: PointerEvent) => {
      setCtrlState(reader, isMac ? event.metaKey : event.ctrlKey);
    });
    listen("blur", () => setCtrlState(reader, false), false);
    if (readerUI) {
      listen("click", (event) => onPopupClick(reader, event));
    }
    windows.set(doc, detach);
  } catch (error) {
    detach?.();
    recordError("attachWindow", error);
  }
}

function detachReader(reader: any): void {
  for (const detach of attachedWindows.get(reader)?.values() ?? []) {
    try {
      detach();
    } catch (error) {
      recordError("detachReader", error);
    }
  }
  attachedWindows.delete(reader);
}

function syncReaders(): void {
  try {
    const readers = (Zotero as any).Reader?._readers ?? [];
    diagnostics.pdfReaders = readers.length;
    for (const reader of attachedWindows.keys()) {
      if (!readers.includes(reader)) detachReader(reader);
    }
    for (const reader of readers) ensureReaderListeners(reader);
  } catch (error) {
    recordError("syncReaders", error);
  }
}

function ensureReaderListeners(reader: any): void {
  if (!reader) return;
  attachWindow(reader, getReaderWindow(reader), true);
  try {
    const internal = reader._internalReader;
    if (!internal) return;
    for (const view of [internal._primaryView, internal._secondaryView]) {
      try {
        attachWindow(reader, view?._iframeWindow ?? null);
      } catch {
        /* view 尚未就绪 */
      }
    }
  } catch {
    /* ignore */
  }
}

export function installPdfBridge(): boolean {
  try {
    const Reader = (Zotero as any).Reader;
    if (!Reader) return false;

    syncReaders();

    renderHandler = (event: any) => {
      try {
        ensureReaderListeners(event?.reader);
      } catch (error) {
        recordError("readerRender", error);
      }
    };

    if (typeof Reader.registerEventListener === "function") {
      for (const type of renderEvents) Reader.registerEventListener(type, renderHandler, config.addonID);
    }

    if (pollTimer === null) {
      pollTimer = setInterval(syncReaders, 2000) as unknown as number;
    }
    diagnostics.pdfBridge = true;
    return true;
  } catch (error) {
    recordError("installPdfBridge", error);
    return false;
  }
}

export function uninstallPdfBridge(): void {
  diagnostics.pdfBridge = false;
  diagnostics.pdfReaders = 0;
  for (const reader of attachedWindows.keys()) detachReader(reader);
  try {
    const Reader = (Zotero as any).Reader;
    if (renderHandler && typeof Reader?.unregisterEventListener === "function") {
      for (const type of renderEvents) Reader.unregisterEventListener(type, renderHandler);
    }
  } catch {
    /* ignore */
  }
  renderHandler = null;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
