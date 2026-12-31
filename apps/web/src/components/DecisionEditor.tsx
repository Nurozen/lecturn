import { T, useGT } from "gt-react";
import { useState } from "react";
import type { ThreadDecision } from "@lecturn/contracts";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "./ui/dialog";

export function DecisionEditor({
  note,
  mode,
  busy,
  onSave,
  onClose,
}: {
  note: ThreadDecision;
  mode: "edit" | "comment";
  busy: boolean;
  onSave: (value: {
    title: string;
    body: string;
    rationale: string | null;
    comment: string | null;
  }) => Promise<boolean>;
  onClose: () => void;
}) {
  const gt = useGT();
  const [title, setTitle] = useState(note.title),
    [body, setBody] = useState(note.body),
    [rationale, setRationale] = useState(note.rationale ?? ""),
    [comment, setComment] = useState(note.comment ?? "");
  const cls = "mt-1 w-full rounded-md border border-border bg-background p-2 text-sm";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {mode === "edit" ? gt("Edit decision") : gt("Personal comment")}
          </DialogTitle>
          <DialogDescription>
            {mode === "edit"
              ? gt("Editing preserves source evidence and does not confirm the decision.")
              : gt("Comments stay separate from the generated note.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void onSave({
                title,
                body,
                rationale: rationale.trim() ? rationale : null,
                comment: comment.trim() ? comment : null,
              }).then((ok) => {
                if (ok) onClose();
              });
            }}
          >
            {mode === "edit" ? (
              <>
                <label className="block text-sm">
                  <T context="noun, field label">Title</T>
                  <input
                    autoFocus
                    className={cls}
                    maxLength={160}
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <T>Decision</T>
                  <textarea
                    className={cls}
                    rows={5}
                    maxLength={4000}
                    required
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </label>
                <label className="block text-sm">
                  <T>Rationale</T>
                  <textarea
                    className={cls}
                    rows={3}
                    maxLength={2000}
                    value={rationale}
                    onChange={(e) => setRationale(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <label className="block text-sm">
                <T context="noun, field label">Comment</T>
                <textarea
                  autoFocus
                  className={cls}
                  rows={6}
                  maxLength={8000}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                />
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                <T>Cancel</T>
              </Button>
              <Button type="submit" disabled={busy || !title.trim() || !body.trim()}>
                {busy ? gt("Saving…") : gt("Save")}
              </Button>
            </div>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
