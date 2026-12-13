# Minds

[Minds](https://getminds.ai) runs research with AI Minds: synthetic respondents grounded in real audience data. This app lets Make scenarios create Studies, draft research plans and read Study summaries.

Ad-hoc research never runs from Make. **Preview a research plan** saves a draft and returns a review link; a person opens it in Minds and confirms the plan before anything runs. **Run an automation** fires only an automation a person has already confirmed in Minds, within the run and response limits confirmed there.

## Connect Minds

1. In Minds, open [API settings](https://getminds.ai/settings/api-keys) and create an API key. It starts with `minds_`.
2. In Make, add a Minds module, click **Create a connection** and paste the key.

## Modules

| Module | What it does |
| --- | --- |
| Watch new studies | Triggers when a new Study is created in your Minds account. |
| Create a study | Creates a Study and optionally attaches existing Audiences. Does not run research. |
| Get a study | Returns a Study by its ID. |
| List studies | Returns Studies, most recently updated first. Use a Make filter to pick Studies by name. |
| Get a study summary | Returns the saved aggregate summary of a Study. `Has summary` is false until one exists. |
| Preview a research plan | Drafts a research plan for a Study, optionally with text or a file or webpage URL to react to, and returns a **Review and run in Minds** link. |
| Run an automation | Starts one run of a confirmed automation whose trigger is External, on an optional URL, text or file item. Needs the automation's signing secret. |
| List automation runs | Returns an automation's runs, newest first, or one run by its ID. |
| Make an API call | Sends an authorized request to any [Minds API](https://getminds.ai/docs/api) endpoint. |

## Run an automation

1. In Minds, create an automation with the **External (Zapier, Make, n8n)** trigger and confirm it. Minds shows its signing secret once; copy it (rotate it in Minds if it is lost).
2. In Make, add **Run an automation**, select the automation and paste the signing secret.
3. Choose the item the automation evaluates, if any. Map a stable ID from the source event (a row or record ID) as the idempotency key: the same ID always returns the same run, so retried executions never start a second run. Without one, every execution starts a new run.

The module returns the run. A run skipped because the daily run or monthly response limit is reached is returned with **Skipped** set, not as an error. Errors: 401 the signature was refused (wrong secret, or the automation is not external or was deleted); 409 the automation is paused or not confirmed; 400 the item does not fit the automation.

## Example scenario

Google Sheets (new row with a research question) → Minds **Create a study** → Minds **Preview a research plan** → Slack (send the review link to the team).

## Support

[Minds API documentation](https://getminds.ai/docs/api) · [Contact](https://getminds.ai/contact)
