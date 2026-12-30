import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@lecturn/contracts";
import { useGT } from "gt-react";
import { NotebookPenIcon, QuoteIcon } from "lucide-react";
import { use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionActionPosition,
  type SelectionActionPoint,
} from "~/lib/selectionActions";
import { Button } from "../ui/button";
import { AssistantCitationCommentEditor } from "./AssistantCitationCommentEditor";
import { observeAssistantCitationCommentSource } from "./AssistantCitationSource";
import { BackgroundThreadContext } from "./backgroundThread";

export interface ThreadNoteSelection {
  citation: AssistantCitation;
  sourceAnchor: AssistantCitationSourceAnchor;
  role: "user" | "assistant";
}

function selectionSourceRole(source: HTMLElement): "user" | "assistant" {
  return source.dataset.citationSourceRole === "user" ? "user" : "assistant";
}

export function AssistantSelectionToolbar({
  viewport,
  threadRef,
  onCite,
  onSaveNote,
}: {
  viewport: HTMLElement | null;
  threadRef: ScopedThreadRef;
  onCite?:
    | ((citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean)
    | undefined;
  onSaveNote?: ((selection: ThreadNoteSelection) => void) | undefined;
}) {
  const [selection, setSelection] = useState<
    (ThreadNoteSelection & { position: SelectionActionPoint; noteable: boolean }) | null
  >(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const gt = useGT();

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- measures the toolbar DOM node and clamps its position inside the window before paint
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const rect = toolbar.getBoundingClientRect();
    toolbar.style.left = `${Math.max(8, Math.min(selection.position.x, window.innerWidth - rect.width - 8))}px`;
    toolbar.style.top = `${Math.max(8, Math.min(selection.position.y, window.innerHeight - rect.height - 8))}px`;
  }, [selection]);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (pointer: SelectionActionPoint | null) => {
      const captured = captureAssistantTextSelection(viewport, window.getSelection());
      const messageId = captured?.source.dataset.assistantCitationSource;
      if (!captured || !messageId) {
        clear();
        return;
      }
      const role = selectionSourceRole(captured.source);
      const noteable =
        onSaveNote !== undefined && !("citationNotesUnsupported" in captured.source.dataset);
      if (!noteable && (role === "user" || !onCite)) {
        clear();
        return;
      }
      const rect = captured.range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = captured.range.commonAncestorContainer;
      const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!captured.range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = document.createRange();
        fragment.selectNodeContents(node);
        if (node === captured.range.startContainer) {
          fragment.setStart(node, captured.range.startOffset);
        }
        if (node === captured.range.endContainer) {
          fragment.setEnd(node, captured.range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      const rects = captured.range.getClientRects();
      const pointerOnText =
        pointer !== null &&
        Array.from(rects).some(
          (line) =>
            pointer.x >= line.left - 8 &&
            pointer.x <= line.right + 8 &&
            pointer.y >= line.top - 8 &&
            pointer.y <= line.bottom + 8,
        );
      setSelection({
        role,
        noteable,
        sourceAnchor: { source: captured.source, range: captured.range, viewport },
        citation: {
          version: 1,
          ...threadRef,
          messageId: MessageId.make(messageId),
          ...captured.selector,
        },
        position: resolveSelectionActionPosition({
          bounds: viewportRect,
          selectionRect: rects.item(rects.length - 1) ?? rect,
          pointer: pointerOnText ? pointer : null,
          viewport: { width: window.innerWidth, height: window.innerHeight },
        }),
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    const focusActions = (event: KeyboardEvent) => {
      const toolbar = toolbarRef.current;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !toolbar ||
        toolbar.contains(event.target as Node)
      )
        return;
      const button = toolbar.querySelector<HTMLButtonElement>("button:not(:disabled)");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      button.focus({ preventScroll: true });
    };
    // Tab belongs to the foreground chat; a background timeline only follows its selection.
    if (!backgroundThread) document.addEventListener("keydown", focusActions, true);
    document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      document.removeEventListener("keydown", focusActions, true);
      document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [backgroundThread, threadRef, viewport, onCite, onSaveNote]);

  if (!selection) return null;
  const tooLong = selection.citation.text.length > ASSISTANT_CITATION_MAX_TEXT_LENGTH;
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  return createPortal(
    <div
      ref={toolbarRef}
      className="fixed z-50 flex max-w-[calc(100vw-1rem)] gap-1 rounded-full border border-border p-1 shadow-lg surface-glass"
      style={{ left: selection.position.x, top: selection.position.y }}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {selection.role === "assistant" && onCite ? (
        <Button
          type="button"
          size="xs"
          variant="glass"
          disabled={tooLong}
          aria-label={
            tooLong ? gt("Selection is too long to cite") : gt("Cite selection in composer")
          }
          onClick={() => {
            if (tooLong || !onCite(selection.citation, selection.sourceAnchor)) return;
            window.getSelection()?.removeAllRanges();
            dismiss();
          }}
        >
          <QuoteIcon aria-hidden="true" className="size-3.5" />
          {tooLong
            ? gt("Shorten selection")
            : gt("Cite", { $context: "verb, button that quotes the selected text" })}
        </Button>
      ) : null}
      {selection.noteable && onSaveNote ? (
        <Button
          type="button"
          size="xs"
          variant="glass"
          disabled={tooLong}
          aria-label={
            tooLong ? gt("Selection is too long to save") : gt("Save selection as a note")
          }
          onClick={() => {
            if (tooLong) return;
            const { role, citation } = selection;
            onSaveNote({
              role,
              citation,
              sourceAnchor: {
                ...selection.sourceAnchor,
                range: selection.sourceAnchor.range.cloneRange(),
              },
            });
            window.getSelection()?.removeAllRanges();
            dismiss();
          }}
        >
          <NotebookPenIcon aria-hidden="true" className="size-3.5" />
          {tooLong ? gt("Shorten selection") : gt("Save note")}
        </Button>
      ) : null}
    </div>,
    document.body,
  );
}

/** Owned by the timeline, so dismissing the selection toolbar does not close the editor. */
export function ThreadNoteSelectionEditor({
  selection,
  onSave,
  onCancel,
}: {
  selection: ThreadNoteSelection;
  onSave: (comment: string) => void;
  onCancel: () => void;
}) {
  const gt = useGT();
  const editorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [voiceSetupOpen, setVoiceSetupOpen] = useState(false);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- positions the note editor DOM next to the selection range before paint and focuses its input
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const rects = selection.sourceAnchor.range.getClientRects();
    const rect =
      rects.item(rects.length - 1) ?? selection.sourceAnchor.range.getBoundingClientRect();
    const bounds = editor.getBoundingClientRect();
    editor.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - bounds.width - 8))}px`;
    editor.style.top = `${Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - bounds.height - 8))}px`;
    inputRef.current?.focus({ preventScroll: true });
  }, [selection]);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- observes the selected source DOM and cancels the editor when it goes away
  useEffect(
    () =>
      observeAssistantCitationCommentSource({
        anchor: selection.sourceAnchor,
        citation: selection.citation,
        onUnavailable: onCancel,
      }),
    [selection, onCancel],
  );
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- document pointerdown listener that cancels the editor on outside clicks
  useEffect(() => {
    // The voice setup dialog is portaled outside the editor; presses in it are not outside.
    if (voiceSetupOpen) return;
    const outside = (event: PointerEvent) => {
      if (!editorRef.current?.contains(event.target as Node)) onCancel();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onCancel, voiceSetupOpen]);
  return createPortal(
    <div
      ref={editorRef}
      // The editor stays mounted while its voice setup dialog replaces it.
      hidden={voiceSetupOpen}
      role="dialog"
      data-slot="popover-popup"
      aria-label={gt("Save thread note")}
      className="fixed z-50 w-80 max-w-[calc(100vw-1rem)] rounded-xl border border-border p-3 shadow-xl surface-glass"
    >
      <p className="mb-2 text-sm font-medium">{gt("Save note")}</p>
      <AssistantCitationCommentEditor
        citation={selection.citation}
        inputRef={inputRef}
        onVoiceSetupOpenChange={setVoiceSetupOpen}
        onSubmit={(comment) => {
          onSave(comment);
          return true;
        }}
        onCancel={onCancel}
      />
    </div>,
    document.body,
  );
}
