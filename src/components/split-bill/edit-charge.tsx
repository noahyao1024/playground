"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ChargeRecord } from "@/lib/store";

/** What of a charge can be put right by hand. Null clears it: undefined would be
 *  dropped from the request and change nothing. */
export type ChargeEdit = { note?: string | null; payment_method_id?: string | null };

/** The picker's value for a charge with no card of its own; no card's id is this. */
const NO_CARD = "none";

/** A charge's note and card, and taking the charge away: what the table on a wider
 *  screen does in place and the phone's list has no room for. */
export function EditCharge({ charge, title, cards, inherited, onSave, onDelete, onClose }: {
  charge: ChargeRecord;
  title: string;
  cards: Array<{ id: string; name: string | undefined }>;
  /** The card its subscription pays with, which stands while it has none of its own. */
  inherited: string | undefined;
  onSave: (change: ChargeEdit) => Promise<boolean>;
  onDelete: () => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState(charge.note ?? "");
  const [card, setCard] = useState(charge.payment_method_id ?? NO_CARD);
  const [saving, setSaving] = useState(false);
  const none = inherited ? `The subscription’s, ${inherited}` : "None";

  async function save() {
    const next = { note: note.trim() || null, payment_method_id: card === NO_CARD ? null : card };
    const change: ChargeEdit = {};
    if (next.note !== (charge.note ?? null)) change.note = next.note;
    if (next.payment_method_id !== (charge.payment_method_id ?? null)) change.payment_method_id = next.payment_method_id;
    if (Object.keys(change).length === 0) { onClose(); return; }
    setSaving(true);
    if (await onSave(change)) onClose();
    else setSaving(false);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="grid gap-4 pt-2">
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Note</Label>
            <Input className="h-9" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
          </div>
          <div className="grid gap-1.5">
            <Label className="text-xs text-muted-foreground">Card</Label>
            <Select value={card} onValueChange={(v) => setCard(v as string)}>
              <SelectTrigger className="w-full h-9">
                <SelectValue>{(id: string | null) => cards.find((c) => c.id === id)?.name ?? none}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_CARD}>{none}</SelectItem>
                {cards.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex justify-between gap-2">
            <Button variant="outline" size="sm" className="text-destructive" onClick={onDelete}><Trash2 /> Delete</Button>
            <Button size="sm" onClick={save} disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
