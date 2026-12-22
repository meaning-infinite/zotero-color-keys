/**
 * 编辑器挂载：包装 Zotero.Notes.registerEditorInstance，等 init 完成后
 * 在笔记编辑器 iframe 上挂捕获阶段的 keydown 监听。
 *
 * Spike 结论（docs/spike/2026-10-23-editor-hook.md）：
 * - 该方法在 EditorInstance.init() 第一行被调用，此时 _iframeWindow 尚不存在
 * - 就绪后 view 位于 iframeWindow._currentEditorInstance._editorCore.view
 * - 同一笔记存在 pane + tab 两个实例
 */

import { diagnostics, recordError } from "./diagnostics";
import { comboFromEvent, matchCommand } from "./keymap";
import { getKeymap } from "./keymapStore";
import { executeCommand } from "./colorCommands";

export interface EditorHandle {
  instance: Record<string, any>;
  iframeWindow: any;
  view: any;
  itemID: number | null;
  listener: ((event: any) => void) | null;
}

const READY_POLL_INTERVAL_MS = 500;
const READY_POLL_MAX_ATTEMPTS = 40;
const SELECTION_STYLE_ID = "color-keys-note-selection";

const handles = new Map<string, EditorHandle>();
const pending = new Set<Record<string, any>>();
let hookInstalled = false;
let originalRegister: ((instance: any) => void) | null = null;
let originalUnregister: ((instance: any) => Promise<void>) | null = null;

function instanceKey(instance: Record<string, any>): string {
  return String(
    instance.instanceID ??
      `${instance._item?.id ?? "unknown"}:${instance._viewMode ?? ""}:${instance._tabID ?? ""}`,
  );
}

function getIframeWindow(instance: Record<string, any>): any {
  try {
    return (
      instance._iframeWindow?.wrappedJSObject ?? instance._iframeWindow ?? null
    );
  } catch {
    return null;
  }
}

function getView(instance: Record<string, any>): any {
  const win = getIframeWindow(instance);
  try {
    return win?._currentEditorInstance?._editorCore?.view ?? null;
  } catch {
    return null;
  }
}

async function waitForEditor(instance: Record<string, any>): Promise<void> {
  if (pending.has(instance)) return;
  pending.add(instance);
  try {
    for (let attempt = 0; attempt < READY_POLL_MAX_ATTEMPTS; attempt += 1) {
      if (!pending.has(instance)) return;
      const win = getIframeWindow(instance);
      const view = getView(instance);
      if (win && view) {
        attachEditor(instance, win, view);
        return;
      }
      await Zotero.Promise.delay(READY_POLL_INTERVAL_MS);
    }
    if (pending.has(instance)) recordError("waitForEditor", "editor iframe not ready within 20s");
  } catch (error) {
    recordError("waitForEditor", error);
  } finally {
    pending.delete(instance);
  }
}

function isEditableTarget(target: any): boolean {
  try {
    let element = target as any;
    while (element && element.nodeType !== 9 /* document */) {
      const tag = String(element.tagName ?? "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") {
        return true;
      }
      if (element.isContentEditable === false && tag !== "body") {
        // 非可编辑容器（例如链接编辑/引用弹层）不拦截
        element = element.parentElement;
        continue;
      }
      if (tag === "body" || tag === "html") break;
      element = element.parentElement;
    }
    return false;
  } catch {
    return false;
  }
}

function isMarkdownMode(instance: Record<string, any>): boolean {
  try {
    const api = (Zotero as any).BetterNotes?.api?.editor;
    if (api?.isMarkdownMode) {
      return !!api.isMarkdownMode(instance);
    }
  } catch {
    /* BN 不存在或版本不支持时忽略 */
  }
  return false;
}

function onKeyDown(handle: EditorHandle, event: any): void {
  try {
    if (!event || event.defaultPrevented) return;
    diagnostics.keydownSeen += 1;
    diagnostics.lastTrace = JSON.stringify({
      key: String(event.key ?? ""),
      code: String(event.code ?? ""),
      altKey: !!event.altKey,
      ctrlKey: !!event.ctrlKey,
      targetTag: String(event.target?.tagName ?? ""),
      editableTarget: isEditableTarget(event.target),
      readOnly: !!handle.instance._readOnly,
      markdown: isMarkdownMode(handle.instance),
      composing: !!event.isComposing,
    });
    if (event.isComposing) return;
    if (handle.instance._readOnly) return;
    if (isMarkdownMode(handle.instance)) return;
    if (isEditableTarget(event.target)) return;

    const combo = comboFromEvent(event, Zotero.isMac);
    if (!combo) return;
    diagnostics.lastCombo = `${combo.mods.join(",")},${combo.key}`;

    const command = matchCommand(getKeymap(), combo);
    if (!command) return;
    diagnostics.lastCommand = command;

    const handled = executeCommand(handle, command);
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  } catch (error) {
    recordError("onKeyDown", error);
  }
}

function attachEditor(
  instance: Record<string, any>,
  iframeWindow: any,
  view: any,
): void {
  const key = instanceKey(instance);
  if (handles.has(key)) return;

  const handle: EditorHandle = {
    instance,
    iframeWindow,
    view,
    itemID: instance._item?.id ?? null,
    listener: null,
  };
  const listener = (event: any) => onKeyDown(handle, event);
  handle.listener = listener;

  try {
    iframeWindow.addEventListener("keydown", listener, true);
  } catch (error) {
    recordError("attachEditor", error);
    return;
  }

  handles.set(key, handle);
  diagnostics.attachedEditors = handles.size;

  try {
    const doc = view.dom.ownerDocument as Document;
    if (!doc.getElementById(SELECTION_STYLE_ID)) {
      const style = doc.createElement("style");
      style.id = SELECTION_STYLE_ID;
      // 让每个文字节点保留自己的字色，选区薄覆在已有底色上。系统高对比度沿用原生选区。
      style.textContent = `
        @media (forced-colors: none) {
          .primary-editor[contenteditable="true"]:not(.ProseMirror-hideselection)::selection,
          .primary-editor[contenteditable="true"]:not(.ProseMirror-hideselection) ::selection {
            color: currentColor;
            background-color: color-mix(in srgb, var(--color-accent, Highlight) 24%, transparent);
          }
        }
      `;
      doc.head.append(style);
    }
  } catch (error) {
    recordError("noteSelectionStyle", error);
  }
}

export function detachEditor(instance: Record<string, any>): void {
  pending.delete(instance);
  const key = instanceKey(instance);
  const handle = handles.get(key);
  if (!handle) return;
  try {
    handle.iframeWindow?.removeEventListener("keydown", handle.listener, true);
    handle.iframeWindow?.document.getElementById(SELECTION_STYLE_ID)?.remove();
  } catch (error) {
    recordError("detachEditor", error);
  }
  handles.delete(key);
  diagnostics.attachedEditors = handles.size;
}

export function detachAllEditors(): void {
  pending.clear();
  for (const handle of [...handles.values()]) {
    detachEditor(handle.instance);
  }
  handles.clear();
  diagnostics.attachedEditors = 0;
}

export function getEditorHandles(): EditorHandle[] {
  return [...handles.values()];
}

export function installEditorHook(): boolean {
  if (hookInstalled) return true;
  const notes = (Zotero as any).Notes;
  if (typeof notes?.registerEditorInstance !== "function") {
    recordError("installEditorHook", "Zotero.Notes.registerEditorInstance missing");
    return false;
  }

  originalRegister = notes.registerEditorInstance;
  originalUnregister = notes.unregisterEditorInstance ?? null;

  notes.registerEditorInstance = function (this: unknown, instance: any) {
    const result = originalRegister?.apply(this, arguments as any);
    diagnostics.registeredEditors += 1;
    try {
      void waitForEditor(instance);
    } catch (error) {
      recordError("registerEditorInstance", error);
    }
    return result;
  };

  if (typeof originalUnregister === "function") {
    notes.unregisterEditorInstance = function (this: unknown, instance: any) {
      try {
        detachEditor(instance);
      } catch (error) {
        recordError("unregisterEditorInstance", error);
      }
      return originalUnregister?.apply(this, arguments as any);
    };
  }

  hookInstalled = true;
  // 插件在笔记已打开时启用，也要为这些现有 iframe 安装选区样式和键盘监听。
  try {
    for (const instance of notes._editorInstances ?? []) void waitForEditor(instance);
  } catch (error) {
    recordError("existingEditors", error);
  }
  return true;
}

export function uninstallEditorHook(): void {
  detachAllEditors();
  try {
    const notes = (Zotero as any).Notes;
    if (!notes) return;
    if (originalRegister) notes.registerEditorInstance = originalRegister;
    if (originalUnregister) notes.unregisterEditorInstance = originalUnregister;
  } catch (error) {
    recordError("uninstallEditorHook", error);
  }
  originalRegister = null;
  originalUnregister = null;
  hookInstalled = false;
}
