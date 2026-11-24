# Boomerang

**Tagline:** Jira refuses Done until past reopens are checked

## For judges

- **Install:** https://developer.atlassian.com/console/install/0f8af956-087a-45aa-9959-0f150420cecd?signature=AYABeN3lW%2B9lPTr%2F3%2FmVjGbskb4AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBt5KcNPoE1LXit8e7of8I0QAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDNVx5TpV9%2F5qy1dG%2BQIBEIA7Z1pzOzingDZnW7qhlVtrr6p2HQotUr5vv6vbjDtdqv9Y1E8VxhiWmeTE55bcqsuNCswhVoIm4NN2GZUAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgH5MelFxD7DKs7W91Do4yFuAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMMtg%2FHe0qpRdcrJrJAgEQgDtFJvxdZhto56MhSH9giVbqybjpbveNE%2Bxr1OOhjrKbh%2FcnWuNVlrksBfUJ5cOeX0RZO3ygC9O0aycgNAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAXBCIBr4ew25CSds6llC1ZAAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwu8BA9ctxmZUdw%2BAYCARCAO2Xup1vYhjpb2SOhC%2BPgUsyfa%2B0k8vz7QkLmuyYGlyLbKdy%2BOrSWe%2FJaLTjkye%2FBqDLFjr3nhXEfSprPAgAAAAAMAAAQAAAAAAAAAAAAAAAAAKDGSX0%2F%2FcWtwABlfp%2BMSOf%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADK5CzcOtr1NHmmnXRglFOA%2FhC9Z0mNIe898IQPCXAB1mf5ebA2sfqYXMLTjYX%2BMyIdjTHY5anXegsYUwRmFzc%2FFrqg%3D&product=jira (production 2.5.0; open as a Jira site admin, pick your site, accept).
- **3-minute tour:**
  1. Open the install link as an admin of a Jira Cloud site, pick your site and click **Install** (Runs on Atlassian, no data leaves Atlassian). In Jira, open **Apps > Boomerang**.
  2. Click **Create sample project** (about 30 s; 32 s measured on a clean site). You get a project (key `BOOM` on a fresh site, otherwise `BMRG` or the first free key) with a history of closes and reopens, already scanned, with the close gate on.
  3. Open `BOOM-42` and move it to **Done**. Jira refuses it and names the 3 of 7 similar work items that came back (the sample pre-arms the gate; on your projects only guarded work items are refused).
  4. Open the **Boomerang** panel on it: **Guard this before closing** lists checks drawn from the earlier reopens. Tick them and Done goes through, or use **Close anyway**.
  5. Back on **Apps > Boomerang > your project**: how many closed work items came back and why; in the bottom card, your guarded close is counted, and the card says it is too few to compare.

## Inspiration

Every team has the ticket that goes to Done on Monday and comes back on Thursday: "not tested on Safari, again", "works on staging only". The reason is already in Jira, in the reopen comments of similar work items. Nobody reads them at the one moment they would help: closing.

## What it does

Boomerang finds every work item that came back after Done, learns why, and puts that history in the way of the Done transition.

- **Panel:** how many similar closed work items came back (same component, epic, labels, similar words), why, and the past cases with their reopen comments.
- **Guard:** 2-3 checks before closing, each citing the past work items it comes from.
- **Close gate:** Jira refuses Done while a guard has open checks. A guard is always started by a person (panel, or Rovo with confirmation), so on your projects the gate never refuses on a score alone: without a guard the panel only warns, '3 of 7 like this came back'. The sample project pre-arms the gate so you can see it at once, e.g. `BOOM-42`: *"Boomerang: 3 of 7 like this came back (BOOM-31, BOOM-24, BOOM-30). Guard it in the Boomerang panel, or Close anyway."* Tick the checks and Done goes through. **Close anyway** is always there, and recorded.
- **Project view:** "14 of 36 closed work items came back", rework days, causes with keys, and the components, work types and epics that come back most. Also in JQL: `boomerangCause = "environment"`. And **guarded vs not guarded**: how many closes that went through a guard came back, next to the unguarded closes of the same period, with counts; under 10 closes per group it says it is too early to compare.
- **Rovo agent** (3 actions): "Did work like this come back after Done?", "Why does this project reopen so much?", "Guard this before I close it". Guarding is an `UPDATE` action, so Rovo asks the person to confirm first.

## How we built it

A Forge app with no egress and no remote endpoints, eligible for **Runs on Atlassian**.

- **Reopens:** a scan reads status changes via the bulk changelog API; Done back to an open status is a reopen, same-person mis-clicks are ignored, and the cause comes from the comment around it. A Jira event trigger catches new reopens live.
- **Checks:** **Forge LLM** turns the reopen comments of similar cases into specific checks. A check citing a key outside those cases is discarded; a fixed checklist per cause is the fallback.
- **Gate:** a function `jira:workflowValidator`, attached to the project workflow through the workflows REST API with one click.
- **UI and data:** Custom UI (React) in the work item panel, project page and global page; Forge KVS plus an issue entity property indexed for JQL.
- **Sample project:** 40 work items whose history is played through real workflow transitions. 67 unit tests; Playwright for live checks; project numbers match an independent recount from Jira REST.

## Challenges we ran into

- **Attaching a validator from code**, so the gate is one click instead of a workflow editor session. It works on company-managed projects only.
- **A refusal that fits:** Jira truncates validator messages, so the keys and the way out come first.
- **Honest numbers.** We replayed the later half of six public Apache Jira projects (Kafka, Hive, Solr, HBase, Calcite, Hadoop: 10,893 closes), scoring each close only on what was known at that moment, and we publish every project we tried. The 8.5% of closes Boomerang rated high came back 1.2 times as often as the average close (3.4% against 2.9%): more often on four projects (HBase 1.7x, Kafka 1.6x), less often on Calcite and Hadoop. That is a weak signal, not a forecast. We also hand-checked the cause labels on 50 real Apache reopens: most of those reopens are release or backport bookkeeping and CI-bot comments, not rework, and the labels were right on only 1 or 2 of the 18 it assigned. Apache is the wrong place to judge the causes; they work where a person writes why they reopened. So Boomerang does not predict; it describes. The score only decides what the panel warns about. The gate refuses only what a person guarded, and the project view counts whether guarded closes came back.

## Accomplishments that we're proud of

- Jira itself refuses Done, and the refusal cites evidence you can open.
- Every check traces back to a past work item; invented citations are dropped.

## What we learned

- Teams already write down why work comes back; Jira just never shows it at closing time.
- A blocker needs an exit. A recorded "Close anyway" is what makes the gate acceptable.
- Validating LLM output against its input matters more than the prompt.

## What's next

- Replay the gate on public Jiras outside Apache, and keep publishing every result, good or bad.
- Publish the guarded-vs-unguarded counts from the first teams using it, whatever they show.
- Team-managed projects, as Jira opens validators to them.

## Built with

Atlassian Forge, Forge LLM, Rovo agents and actions, Jira workflow validators, Forge KVS, Jira entity properties (JQL), Custom UI, React, Node.js 22, Vitest, Playwright.

## Gallery

1. `docs/foto/hero-2.png`: Jira refuses Done on BOOM-42 and names the 3 of 7 similar work items that came back.
2. `docs/foto/hero-1.png`: The panel on BOOM-41: 6 of 10 similar work items came back, why, and the checks that guard Done.
3. `docs/foto/hero-3.png`: Rovo proposes the guard for BOOM-41, the person confirms, the checks are written with their sources.
4. `docs/foto/hero-4.png`: Project view of BOOM: 14 of 36 closed work items came back, rework days, causes with keys.
5. `docs/foto/hero-5.png`: One click creates the sample project, about 30 seconds on a clean site.
6. `docs/foto/hero-6.png`: Guarded vs not guarded on BOOM after the guarded close of BOOM-42: counts only, too few closes to compare yet.
