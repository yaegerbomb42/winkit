# Quotes, credit and receipts

A task is quoted before it runs. Code: `daemon/market/`, UI: `src/components/app/Quotes.tsx`.

| | Real | Heuristic | Not open yet |
|---|---|---|---|
| Prices | OpenRouter's public list, with its date, refreshed daily | | Models it does not list show no price |
| Tokens and time | Median of your own runs, from 5 on | Fixed turns per effort level before that | |
| Chance to pass | Your own pass rate, from 20 runs on | Labelled "Heuristic estimate" before that | |
| Limits | Spend and time stop the run | Spend mid-run is tokens at list price | |
| Credit | Ledger, holds, charges, refunds | | Buying credit: `POST /market/checkout` answers 501 |
| Hosted models | Run on Winkit's keys when `WINKIT_HOSTED_MODELS="profileId|model,..."` is set | | Shown closed until then |

**What a hosted run costs.** The price is the estimate plus 30%, rounded up to $0.50.
It is held when the run starts. Verified Pass pays it. Best Checkpoint pays the model
cost used, at most half the price. Failed, Needs Input and Uncertain pay nothing.
Own keys and local models never pay Winkit.

**Uncertain** means the server restarted before the run reported a result. The hold is
returned and the run is not repeated.

"Verified Pass" means the last test, lint or build command the agent ran succeeded. It is
not an independent audit.

Routes (all scoped to the signed-in owner; another owner's id is a 404; bodies over 32 KB
are a 413): `POST /market/quotes`, `GET /market/quotes/:id`, `GET /market/account`,
`POST /market/credits` (owner of the server only, needs a repeat-safe `key`), and
`quote: { id, offerId, customize }` on `POST /runs`.
