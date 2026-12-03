# ADR 0014 — Invoice validation: the issue day from the QR code, and how the rules are read

- **Status:** accepted
- **Date:** 2026-12-03
- **Decides:** open decision D1 of the implementation plan

## Context

FR-PU08b treats an invoice SEFAZ does not know by its age: issued less than 24h ago, it may have been issued in offline contingency and not transmitted yet, so the validation waits; older, it is rejected. SEFAZ cannot give that age, since it does not know the invoice. The 44-digit access key carries only the year and month of the issue (YYMM).

The DANFE of every NFC-e has a QR code. Its `p` parameter starts with the access key, the layout version and the environment. In layouts 2.00 and 3.00 of the MOC DANFE NFC-e (3.00 came with NT 2025.001 and both are accepted), the QR code of an invoice issued in **offline contingency** also carries the two-digit issue day as its fourth field. The emission type in position 35 of the key (`tpEmis` = 9) says whether the invoice was issued that way.

Phase 3 also had to settle how a few requirements are read where they leave room.

## Decision

### D1: the issue day comes from the QR code

The customer submits either the bare key or the QR code content (`InvoiceReference.parse`). For a not-found invoice:

- **Bare key, or a key issued normally:** rejected (`INVOICE_NOT_FOUND`). Nothing tells its age, and an invoice issued normally reaches SEFAZ at once.
- **Contingency QR code:** the day comes from the QR code, the year and month from the key. The invoice may have been issued as late as the end of that day anywhere in Brazil (24:00 UTC-5), so the validation waits until 24h after that, then rejects. The rule is evaluated again on every reprocessing.
- **A day that had not started anywhere in Brazil (00:00 UTC-2) by the submission:** rejected. Without this, a QR code with a day in the future would hold a purchase for as long as the day is far away.

The QR code signature is not checked: checking it needs the issuer's certificate (3.00) or CSC (2.00), and the day it protects can only delay a rejection. It never approves an invoice SEFAZ does not know, and once SEFAZ knows the invoice, its issue date is the one used. A forged day costs at most about 51 hours of retries for that one purchase.

### How the requirements are read

- **The 30 days of FR-PU05/FR-PU06 count up to the submission,** not up to the validation. A SEFAZ outage of up to 48h must not cost the customer a purchase submitted in time. Exactly 30 days is approved; 30 days and 1 ms is rejected.
- **The 48h window of FR-PU08 starts at the submission.** At 48h exactly the purchase goes to review; the window is a setting (NFR-PU06).
- **A registered but inactive store** is not approved (FR-PU05 asks for an active store) and goes to review like an unregistered CNPJ (FR-PU07). An admin can decide what a deactivation means for invoices already issued.
- **An invoice whose CNPJ differs from the one in the key** goes to review. The store is looked up by the key's CNPJ, so the two must agree before approving.
- **Order of the checks for a found invoice:** issuer mismatch, then age, then CPF, then store. A rejection beats a review: an old invoice of an unknown store is rejected rather than queued for an admin.
- **Only NFC-e keys are accepted:** model 65, and emission type 1 (normal) or 9 (offline contingency), the two an NFC-e can have. A state code outside the 27 IBGE codes, a month outside 01–12 or an invalid issuer CNPJ is refused synchronously (FR-PU03).
- **Review decisions** (FR-PU09) are already in the aggregate, since the state machine needs them: only from `UNDER_REVIEW`, with a mandatory reason, the reviewer and the time. The admin API is Phase 4.

### The check digit cannot catch every single-digit change

Modulo 11 maps remainders 0 and 1 to the same check digit, 0. A change to one digit that moves the remainder between them keeps the check digit valid. The plan asked for a property test that **any** single-digit change is rejected; that is false for keys with check digit 0, on any correct implementation. The property test covers keys whose check digit is not 0, where it holds, and a separate test shows a concrete key with check digit 0 and a changed digit that passes. SEFAZ catches such a key as not found.

### SEFAZ adapter and fake-sefaz

- `HttpFakeSefazValidator`: 3 s timeout per request, 3 requests per lookup (the first and 2 retries, NFR-PU02 and NFR-G08), exponential backoff with equal jitter, and a circuit breaker that counts failed lookups, not requests. A 404 is an answer: it is not retried and counts as a success for the circuit. Any technical failure, including an open circuit or a malformed answer, comes back as `unavailable`; the adapter never throws.
- The circuit breaker moved from the gateway's domain to `libs/kernel`. Purchases is its second user, and it is a framework-free building block, not a business rule.
- fake-sefaz builds its seed keys when it starts, from issue dates relative to that moment (`issuedDaysAgo`), so the 30-day scenarios never go stale and each key's YYMM matches its issue date. `GET /_admin/invoices` lists them by scenario.

## Alternatives considered

- **Key alone, "same month" instead of 24h:** keeps FR-PU08b only roughly; an invoice from the 1st would wait until the end of the month.
- **Issue date typed by the customer:** the same "it can only delay" argument holds, but it asks the customer for something the QR code they scan already has.
- **The issuer's time zone from the state code:** a tighter window per state, for 24h of slack the generous bound already covers. Amazonas spans two time zones anyway.

## Consequences

- Phase 4's submission endpoint takes the key or the QR code content, and stores the contingency issue day with the purchase so every reprocessing can apply FR-PU08b.
- The alphanumeric CNPJ (Receita Federal, from July 2026) is not accepted yet, in the CNPJ value object nor in the key. Stores and invoices with one would be refused as invalid.
