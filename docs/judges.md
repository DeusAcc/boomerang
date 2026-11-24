# Boomerang: judges' guide (about 3 minutes)

## Install (3 steps)
1. Open the install link from the Codegeist submission page, signed in as an admin of a Jira Cloud site.
2. Pick your site and click **Install** (production environment; Runs on Atlassian, no data leaves Atlassian).
3. In Jira, open **Apps → Boomerang**.

## Try it
1. On the Boomerang page click **Create sample project**. In about 30 seconds you get a Jira project
   (key `BOOM` on a fresh site, otherwise `BMRG` or the first free key) with a realistic history of
   closes and reopens, already scanned, with the close gate on.
2. Open work item **`<KEY>-42`** (e.g. `BOOM-42`) and move it to **Done**.
   The gate refuses it: 3 of 7 similar work items came back, with their keys (the sample pre-arms the gate;
   on your projects only guarded work items are refused).
3. Open the **Boomerang** panel on the same work item: **Guard this before closing** lists the checks
   that would have caught the earlier reopens. Tick them and Done goes through, or use **Close anyway**.
4. Back on **Apps → Boomerang → your project**: how many closed work items came back, and why.
5. Project view, bottom card: your guarded close is counted, and the card says it is too few to compare.

Tested end to end on a clean site through the install link (sample in 32 s, Done refused on BOOM-42).
