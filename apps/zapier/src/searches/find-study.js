const { PAGE_SIZE, request, toZapierRecord, unwrapData } = require("../client");
const { STUDY_LIST_PARAMS, studyIdField, studyOutputFields, studySample } = require("../study-fields");

const MAX_NAME_SEARCH_PAGES = 10;
// GET /studies rejects a search term longer than this.
const MAX_SEARCH_TERM_LENGTH = 200;

// The term only narrows the list; the exact-name check below decides. So it
// may be any part of the name the API accepts and matches literally: the API
// reads a backslash as an escape character, so the term is the longest part
// of the name without one, cut to the length limit.
const searchTermFor = (name) => {
  const longest = name.split("\\").reduce((best, part) => (part.trim().length > best.length ? part.trim() : best), "");
  return longest.slice(0, MAX_SEARCH_TERM_LENGTH).trim();
};

// The API filters by name (case-insensitive substring) on an indexed column
// and the summary view leaves out each Audience's Minds, so a large account
// answers in one small request. The exact-name rule stays here.
const findByName = async (z, name) => {
  const wanted = name.trim().toLowerCase();
  const search = searchTermFor(name.trim());
  for (let page = 0; page < MAX_NAME_SEARCH_PAGES; page += 1) {
    const payload = await request(z, {
      method: "GET",
      path: "/studies",
      params: { ...STUDY_LIST_PARAMS, ...(search ? { search } : {}), limit: PAGE_SIZE, offset: page * PAGE_SIZE },
    });
    const studies = unwrapData(payload);
    if (!Array.isArray(studies)) throw new Error("Minds returned an invalid Study list.");
    const match = studies.find((study) => String(study.name || "").trim().toLowerCase() === wanted);
    if (match) return match;
    if (studies.length < PAGE_SIZE) return null;
  }
  return null;
};

const perform = async (z, bundle) => {
  const { studyId, name } = bundle.inputData;
  if (studyId) {
    const response = await request(z, {
      method: "GET",
      path: `/studies/${encodeURIComponent(studyId)}`,
      skipThrowForStatus: true,
    });
    // A missing Study is an empty search result, not an error.
    if (response.status === 404) return [];
    response.throwForStatus();
    return [toZapierRecord(unwrapData(response.data))];
  }
  if (name) {
    const study = await findByName(z, name);
    return study ? [toZapierRecord(study)] : [];
  }
  throw new z.errors.Error("Enter a Study or a Study name to search for.", "InvalidInput", 400);
};

module.exports = {
  key: "find_study",
  noun: "Study",
  display: {
    label: "Find Study",
    description: "Finds a Minds Study by ID or exact name.",
  },
  operation: {
    perform,
    inputFields: [
      studyIdField({
        required: false,
        helpText: "Choose a Study or map a Study ID. Leave empty to search by name.",
      }),
      {
        key: "name",
        label: "Study Name",
        type: "string",
        required: false,
        helpText: "Exact Study name (case-insensitive). Used when no Study ID is given.",
      },
    ],
    sample: studySample,
    outputFields: studyOutputFields,
  },
};
