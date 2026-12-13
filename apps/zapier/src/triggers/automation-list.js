const { pageParams, request, toZapierRecord, unwrapData } = require("../client");

// Hidden trigger that feeds the Automation dropdowns. Only automations with
// the external trigger can be started from Zapier, so others are left out.
const perform = async (z, bundle) => {
  const payload = await request(z, {
    method: "GET",
    path: "/automations",
    params: pageParams(bundle),
  });
  const data = unwrapData(payload);
  const automations = data && Array.isArray(data.automations) ? data.automations : null;
  if (!automations) throw new Error("Minds returned an invalid automation list.");
  return automations
    .filter((automation) => automation && automation.trigger && automation.trigger.kind === "external")
    .map(({ id, name, status, pausedReason, questionnaire }) =>
      toZapierRecord({
        id,
        name: status === "active" ? name : `${name} (${status}${pausedReason ? `: ${pausedReason}` : ""})`,
        status,
        itemSlot: (questionnaire && questionnaire.itemSlot) || null,
      }),
    );
};

module.exports = {
  key: "automation_list",
  noun: "Automation",
  display: {
    label: "List Automations",
    description: "Lists automations with an external trigger for dropdowns.",
    hidden: true,
  },
  operation: {
    perform,
    canPaginate: true,
    sample: {
      id: "77777777-7777-4777-8777-777777777777",
      name: "Weekly ad check",
      status: "active",
      itemSlot: { label: "the ad", accepts: ["url", "file"], required: true },
    },
    outputFields: [
      { key: "id", label: "Automation ID" },
      { key: "name", label: "Automation Name" },
      { key: "status", label: "Status" },
    ],
  },
};
