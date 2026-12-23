'use client'
// "Raise invoice" on the client page (interns, Senior Accountants, Admins; spec: specs/invoice-requests-v1.md).
// The team picks the invoice date and amount; the request goes to the Payment Automation "Invoice requests" tab.
// The server action checks the role, the client's scope, the values and repeats.
import { ReceiptIndianRupee } from 'lucide-react'
import { useActionState, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export type InvoiceFormValues = { invoiceDate: string; amount: string; note: string }

export type InvoiceActionState = {
  ok: boolean
  error: string | null
  /** After a save: "₹12,500.50 dated 15 Dec 2026". */
  summary: string | null
  /** What was typed, so the form keeps it when the server says no (React resets a form after its action). */
  values: InvoiceFormValues | null
}

type Action = (prev: InvoiceActionState, formData: FormData) => Promise<InvoiceActionState>

export function RaiseInvoiceButton({
  clientId,
  clientName,
  today,
  hasDeal,
  action,
}: {
  clientId: string
  clientName: string
  /** IST today as YYYY-MM-DD, the default invoice date. */
  today: string
  /** False when neither the client nor its parent group has a HubSpot deal (the request would be refused). */
  hasDeal: boolean
  action: Action
}) {
  const [open, setOpen] = useState(false)
  // A fresh form (and result) every time the dialog opens.
  const [round, setRound] = useState(0)

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) setRound((r) => r + 1)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" className="press h-[42px] rounded-xl px-4">
          <ReceiptIndianRupee aria-hidden />
          Raise invoice
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Raise invoice</DialogTitle>
          <DialogDescription>
            For {clientName}. The request goes to Payment Automation, where billing sends the invoice to the client.
          </DialogDescription>
        </DialogHeader>
        {hasDeal ? (
          <RaiseInvoiceForm key={round} clientId={clientId} today={today} action={action} onDone={() => setOpen(false)} />
        ) : (
          <>
            <p className="text-sm text-muted-foreground" role="note">
              This client has no HubSpot deal linked, so an invoice cannot be raised yet. Ask an admin to link the deal.
            </p>
            <DialogFooter>
              <DialogClose asChild>
                <Button variant="outline">Close</Button>
              </DialogClose>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function RaiseInvoiceForm({
  clientId,
  today,
  action,
  onDone,
}: {
  clientId: string
  today: string
  action: Action
  onDone: () => void
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false, error: null, summary: null, values: null })

  if (state.ok) {
    return (
      <>
        <p className="text-sm" role="status">
          Invoice request sent{state.summary ? <> for <span className="font-mono">{state.summary}</span></> : null}. The
          billing team will see it in Payment Automation.
        </p>
        <DialogFooter>
          <Button onClick={onDone}>Done</Button>
        </DialogFooter>
      </>
    )
  }

  const v = state.values
  return (
    <form action={formAction} className="flex flex-col gap-4">
      <input type="hidden" name="clientId" value={clientId} />
      <div className="grid gap-1.5">
        <Label htmlFor="invoice-date">Invoice date</Label>
        <Input id="invoice-date" name="invoiceDate" type="date" required defaultValue={v?.invoiceDate ?? today} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="invoice-amount">Amount (₹, before GST)</Label>
        <Input
          id="invoice-amount"
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          required
          maxLength={20}
          placeholder="12,500"
          defaultValue={v?.amount ?? ''}
          className="font-mono"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="invoice-note">Note (optional)</Label>
        <Textarea
          id="invoice-note"
          name="note"
          maxLength={500}
          rows={3}
          placeholder="What the invoice is for"
          defaultValue={v?.note ?? ''}
        />
      </div>
      {state.error && (
        <p className="text-xs text-destructive" role="alert">
          {state.error}
        </p>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? 'Sending...' : 'Raise invoice'}
        </Button>
      </DialogFooter>
    </form>
  )
}
