'use client'
// "WhatsApp group" on the client page, for a client with none yet (Admin and Engineer; spec: specs/gtm-ops-link.md).
// Replaces the hand edit in Supabase for a client set up from Shadow GTM. The server action checks the role, the id
// format and that no other client has the group.
import { useActionState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export type GroupActionState = { ok: boolean; error: string | null }

export function WhatsappGroupForm({
  clientId,
  action,
}: {
  clientId: string
  action: (prev: GroupActionState, formData: FormData) => Promise<GroupActionState>
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false, error: null })
  return (
    <form action={formAction} className="flex flex-col gap-3">
      <p className="text-[13px] text-muted-foreground">
        No WhatsApp group yet, so no messages, health score or tickets. Add the group once the team has created it in Periskope.
      </p>
      <input type="hidden" name="clientId" value={clientId} />
      <div className="grid gap-1.5">
        <Label htmlFor="wa-group-id">Group id</Label>
        <Input id="wa-group-id" name="groupId" required maxLength={60} placeholder="120363012345678901@g.us" className="font-mono" />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="wa-group-name">Group name</Label>
        <Input id="wa-group-name" name="groupName" required maxLength={120} />
      </div>
      {state.error && (
        <p className="text-xs text-destructive" role="alert">
          {state.error}
        </p>
      )}
      <div>
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? 'Saving...' : 'Add group'}
        </Button>
      </div>
    </form>
  )
}
