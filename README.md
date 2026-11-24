# Boomerang

**Jira shows which work like this came back after Done and why, and refuses Done while the checks drawn from those cases are open.**

Teams close work items that bounce back days later: "not tested on Safari, again", "works on staging only",
"we needed both login flows". The reason is already in the Jira history, in the reopen comments of similar work
items, but nobody reads it at the moment of closing. Boomerang reads it for you and puts it in the way of the
Done transition.

![The panel on BOOM-41: 6 of 10 similar work items came back, why, and the checks that guard Done](docs/foto/hero-1.png)

## How it works

1. **Reads the history.** A scan reads each work item's status changes once (bulk changelog API) and finds every
   reopen: Done back to an open status. Mis-clicks (closed and reopened by the same person within minutes) are
   ignored. The reason of each reopen comes from the comment written around it; new reopens are caught live by
   a Jira event trigger.
2. **Compares with similar work.** On any work item, the **Boomerang panel** shows how often similar closed work
   (same component, epic, labels, similar words) came back, why, and the past cases with their reopen comments.
3. **Guards Done.** "Guard this before closing" (or asking the Rovo agent) writes 2-3 checks, each citing the
   past work items it comes from. Checks are proposed by **Forge LLM** from the reopen comments of those cases; a
   check citing a key that is not among the given cases is discarded, and a fixed checklist per cause is the fallback.
4. **Jira refuses Done** while checks are open. A **workflow validator** blocks the transition with a message that
   names the past work items. Tick the checks in the panel and Done goes through. **Close anyway** is always
   there, and it is recorded. The sample project also pre-arms the gate on work whose similar items came back often, so you see a refusal without setup; on your projects Done is refused only on work items someone guarded.

![Jira refuses Done on BOOM-42 and names the 3 of 7 similar work items that came back](docs/foto/hero-2.png)

### Rovo agent

The **Boomerang** Rovo agent answers "Did work like this come back after Done?", "Why does this project reopen so
much?" and "Guard this before I close it". Guarding is an `UPDATE` action, so Rovo asks the person to confirm
before anything is written.

![Rovo proposes the guard for BOOM-41, the person confirms, the checks are written with their sources](docs/foto/hero-3.png)

### Project view

Per project (project page, or from the Boomerang app page): reopen rate, rework days, causes with example work
items, the components, work types and epics that come back most. **Turn on close gate** adds the validator to the
project's workflow (company-managed projects, Jira admin). **Guarded vs not guarded** counts how many closes that
went through a guard came back, next to the unguarded closes of the same period; under 10 closes per group it says
it is too early to compare. Reopen data is also searchable in JQL:
`issue.property[boomerang].reopens > 1`, `boomerangCause = "environment"`, `issue.property[boomerang].guardOpen > 0`.

![Project view of BOOM: 14 of 36 closed work items came back, rework days, causes with keys](docs/foto/hero-4.png)

## Install

**Install link:** shared on the Codegeist submission page (Forge distribution link of the production
environment). Open it as a Jira site admin, pick your site, accept the scopes.

To install from source instead:

```bash
npm ci && npm run build            # UI bundle (resources/ui/build)
forge register                     # once, to own the app id
forge deploy -e production
forge install --product jira --site <your-site>.atlassian.net -e production
```

Requirements: Jira Cloud; Rovo enabled on the site for the agent; the close gate needs a company-managed project
(team-managed projects do not accept app validators). Everything else works on any project.

## Demo data in one click

Open **Apps > Boomerang** in Jira and click **Create sample project** (Jira admin). In about 30 seconds Boomerang
creates a company-managed project with 40 work items whose history is played through **real workflow
transitions** (closes as you, reopens with a QA comment as the app), scans it, and turns on the close gate. You
land on the project view; open BOOM-42 and move it to Done: Jira refuses it and names the work items that came back.

Measured on a clean site through the install link: click to project view with the gate on, 32 s. The numbers in the
project view match an independent recount from Jira REST.

![Guarded vs not guarded on BOOM: counts only, too few closes to compare](docs/foto/hero-6.png)

![Home: create the sample project](docs/foto/hero-5.png)

## Runs on Atlassian

Boomerang is a Forge app with no external services: the version deployed is eligible for the **Runs on
Atlassian** program (`forge eligibility`).

| Piece | Forge |
|---|---|
| Panel, project page, app page | Custom UI (`jira:issueContext`, `jira:projectPage`, `jira:globalPage`) |
| Close gate | `jira:workflowValidator` (function), attached to the workflow with the Jira workflows REST API |
| Checks from reopen comments | **Forge LLM** (`@forge/llm`, Claude Haiku), no external model API |
| Agent | `rovo:agent` with 3 actions (2 `GET`, 1 `UPDATE` confirmed by the person) |
| Live reopens | `trigger` on issue updated / commented |
| Data | Forge KVS; issue entity property `boomerang` indexed for JQL |

No egress permissions, no remote endpoints: the data never leaves Atlassian.

## Development

```bash
npm test              # 67 unit tests (core logic + service on in-memory Jira/KVS fakes)
forge lint
npm run lint:offline   # same checks, no Forge login
```

Code: `src/core` (pure logic: reopen detection, causes, similarity, stats, gate, checks), `src/forge` (Jira
adapter, KVS, Forge LLM, service), `resources/ui` (React). Live checks were run with Playwright against a Jira Cloud site.
