# A client asking for a call is an urgent alert

Status: built 24 Dec 2026. No schema change. Takes effect when deployed.

## Problem

24 Dec, 5:19 pm: a client wrote "U r available for call". Both council models judged it chit chat (`no_action`), so there
was no ticket and nobody was alerted. "Please call . Need to understand a few things" was lost the same way on 3 Dec.

## Rules

1. **Always on a ticket.** When `asksForCall` matches, a note in the prompt tells both models it is a request, never chit
   chat. Every other message keeps the prompt it had before. If the votes still end in
   `no_action`, `keepCallRequest` (`lib/council/call-request.ts`) puts the message on the ticket a model named, else on a
   call request ticket that is already open, else opens one titled "Client asks for a call". A call request never closes
   a ticket.
2. **What counts** (`asksForCall`, deterministic): "please call", "call me", "available for call", "can we connect now",
   "quick call at 2:30?", "call karo". Not: the client will call us, a call that already happened, "call the vendor",
   "any doubts call me". English and Hinglish in Latin letters only. A wording it misses is judged as
   before; add it to the list and to `call-request.test.ts`.
3. **Urgent card at once** (`runTeamsNotifyJob`). Red heading "URGENT: <client> is asking for a call", ahead of every
   other card: one to the client's interns (kind `reminder`) and one to the senior accountant (kind `escalation`; the
   Admins when there is no senior in Teams). Each has its own claim, ref `<ticket>@<time of the request>#call`, so a
   failure on one side never costs the other its card. With no intern in Teams the senior gets one card. If the ticket's
   own card has not gone out yet, the first urgent card stands for it and claims it too. Unpaid bill tickets count.
4. **Once per request.** Repeats on the same day before anyone answers send no other card; a request on a later day does,
   because a call made by phone is not visible here. No card when someone on our team has already written in the group
   since. Our automatic replies do not count as an answer.
5. The ordinary reminder (60 min) and escalation (120 min) still follow if nobody replies (not on unpaid bill tickets).

## Timing

The council reads messages every 15 minutes and cards go out every 5, so the card arrives up to about 20 minutes after
the message. Cards go out Mon to Sat, 10:00 to 19:00; a request outside those hours is sent at 10:00.

## Limits

A call made by phone is not visible to Shadow: the ticket stays open until someone closes it or writes in the group.
