"use strict";

const LAYER_LABELS = {
  funding_awards: "funding awards",
  recipient_reported_use: "recipient-reported uses",
  transfer_or_contribution: "transfers and contributions",
  announcement_or_program_commitment: "program announcements",
  budget_authority: "budget authorities",
  reported_actual_expenditure_control: "reported expenditure controls",
};

const state = {
  climate: "all_positive",
  fy: "all",
  confidence: "high",
  awardMetric: "count",
  organizationSearch: "",
  recipientMetric: "count",
  activityLayer: "funding_awards",
  activityMetric: "count",
  researchMetric: "count",
  timeLayer: "funding_awards",
  timeMetric: "count",
  organizationLayer: "funding_awards",
  organizationMetric: "count",
};

let manifest = null;
let records = [];
let awards = [];
let recordById = new Map();
let awardById = new Map();
let awardByRecordId = new Map();
const detailBuckets = new Map();
let currentDialogRecords = [];
let chartSnapshots = {};
let toastTimer = null;
let reviewEditor = { enabled: false, vocab: {}, override_count: 0 };

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function escapeXml(value) {
  return escapeHtml(value);
}

function fmtNumber(value) {
  return new Intl.NumberFormat("en-CA", { maximumFractionDigits: 0 }).format(value || 0);
}

function fmtCurrency(value, compact = false) {
  const options = compact
    ? { style: "currency", currency: "CAD", notation: "compact", maximumFractionDigits: 1 }
    : { style: "currency", currency: "CAD", maximumFractionDigits: 0 };
  return new Intl.NumberFormat("en-CA", options).format(value || 0);
}

function fyLabel(value) {
  return value === "Unknown FY" ? value : `FY ${value}`;
}

function stageLabel(value) {
  return LAYER_LABELS[value] || String(value || "unknown stage").replaceAll("_", " ");
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("visible"), 2600);
}

function scopeMatches(scope) {
  if (state.climate === "all_positive") {
    return ["adaptation", "mitigation", "adaptation_and_mitigation"].includes(scope)
      || (state.confidence === "all" && scope === "climate_related_uncertain");
  }
  return scope === state.climate;
}

function baseMatches(item) {
  return item.review_inclusion !== "exclude"
    && scopeMatches(item.climate_scope)
    && (state.fy === "all" || item.fy === state.fy)
    && (state.confidence === "all" || item.confidence_band === "high");
}

function filteredAwards() {
  return awards.filter((item) => baseMatches(item) && item.funder_level === "provincial");
}

function filteredRecords() {
  return records.filter(baseMatches);
}

function localFirstNationsAwards() {
  return filteredAwards().filter((item) => ["local_government_recipient", "first_nation_recipient"].includes(item.awardee_role));
}

function fundedOrganizationAwards() {
  return filteredAwards().filter(
    (item) => !["local_government_recipient", "first_nation_recipient"].includes(item.awardee_role),
  );
}

function itemsForLayer(layer) {
  if (layer === "funding_awards") return filteredAwards();
  return filteredRecords().filter((item) => item.stage_group === layer);
}

function itemAmountEligible(item) {
  if (Object.hasOwn(item, "representative_record_id")) return item.value_eligible;
  return item.value_eligible && item.amount_use_rule === "eligible_within_same_stage_only";
}

function group(items, labelFn, metric = "count", valuePredicate = itemAmountEligible) {
  const grouped = new Map();
  for (const item of items) {
    const label = labelFn(item) || "Unknown";
    const increment = metric === "value" ? (valuePredicate(item) ? Number(item.amount || 0) : 0) : 1;
    if (metric === "value" && increment <= 0) continue;
    if (!grouped.has(label)) grouped.set(label, { label, value: 0, items: [] });
    const entry = grouped.get(label);
    entry.value += increment;
    entry.items.push(item);
  }
  return [...grouped.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

function reportedValueEligible(item, layer) {
  const amount = Number(item.amount || 0);
  if (!Number.isFinite(amount) || amount <= 0 || item.data_confidence === "conflicted") return false;
  // Award rows already collapse amendments and repeated disclosures to one
  // representative value. Financial confidence still gates dollar tabulation;
  // candidate climate scope never makes an unverified amount additive.
  if (layer === "funding_awards") return item.value_eligible === true;
  // LGCAP responses are a separate recipient-reported-use layer. Sum only
  // reconciled additive components. These combine spent/planned or
  // spent/committed amounts and must not be presented as expenditure.
  if (layer === "recipient_reported_use") {
    return item.stage_group === "recipient_reported_use"
      && item.amount_use_rule === "eligible_within_same_stage_only"
      && ["recipient_reported", "source_reported", "confirmed", "supported"].includes(item.financial_confidence);
  }
  return itemAmountEligible(item);
}

function groupCountAndValue(items, labelFn, layer) {
  const grouped = new Map();
  for (const item of items) {
    const label = labelFn(item) || "Unknown";
    if (!grouped.has(label)) grouped.set(label, { label, value: 0, reportedValue: 0, valueCoverage: 0, items: [] });
    const entry = grouped.get(label);
    entry.value += 1;
    entry.items.push(item);
    if (reportedValueEligible(item, layer)) {
      entry.reportedValue += Number(item.amount || 0);
      entry.valueCoverage += 1;
    }
  }
  return [...grouped.values()].sort((a, b) => b.value - a.value || b.reportedValue - a.reportedValue || a.label.localeCompare(b.label));
}

function dualMetricCoverageNote(items, layer) {
  const covered = items.filter((item) => reportedValueEligible(item, layer)).length;
  if (layer === "funding_awards") {
    return `Dollar totals use one source-supported representative value for ${fmtNumber(covered)} of ${fmtNumber(items.length)} distinct awards. Initial values, amendment amounts and repeated disclosures are not added to amended totals. These are award ceilings or commitments, not expenditure.`;
  }
  if (layer === "recipient_reported_use") {
    return `Dollar totals use ${fmtNumber(covered)} of ${fmtNumber(items.length)} reconciled recipient-reported components. LGCAP responses combine spent/planned or spent/committed amounts; they are not audited expenditure and are kept separate from funding awards.`;
  }
  return `Dollar totals are shown for ${fmtNumber(covered)} of ${fmtNumber(items.length)} records that meet this layer's additive-use and financial-confidence rules.`;
}

function rowsForMetric(rows, metric) {
  if (metric === "count") return rows;
  return rows
    .filter((row) => row.reportedValue > 0)
    .map((row) => ({ ...row, value: row.reportedValue }));
}

function orderedFiscalGroups(items) {
  return group(items, (item) => item.fy, "count").sort((a, b) => {
    if (a.label === "Unknown FY") return 1;
    if (b.label === "Unknown FY") return -1;
    return Number.parseInt(a.label, 10) - Number.parseInt(b.label, 10);
  });
}

function renderBarChart(id, data, options = {}) {
  const container = $(`#${id}`);
  const rows = options.preserveOrder ? data : data.slice(0, options.limit || 15);
  const metric = options.metric || "count";
  const max = Math.max(...rows.map((row) => row.value), 0);
  chartSnapshots[id] = {
    title: options.title || "Chart",
    metric,
    data: rows.map(({ label, value, reportedValue, valueCoverage }) => ({
      label: options.labelFormatter ? options.labelFormatter(label) : label,
      value,
      reportedValue: options.showReportedValue ? reportedValue : undefined,
      valueCoverage: options.showReportedValue ? valueCoverage : undefined,
    })),
  };
  if (!rows.length) {
    container.innerHTML = `<p class="empty-chart">No qualifying records were identified for this selection.</p>`;
    return;
  }
  container.innerHTML = `<div class="bar-chart">${rows.map((row, index) => {
    const width = max ? Math.max((row.value / max) * 100, 1.5) : 0;
    const displayLabel = options.labelFormatter ? options.labelFormatter(row.label) : row.label;
    const displayValue = metric === "value" ? fmtCurrency(row.value, true) : fmtNumber(row.value);
    const secondaryValue = options.showReportedValue
      ? `<small>${escapeHtml(fmtCurrency(row.reportedValue, true))} reported value</small>`
      : "";
    const ariaSecondary = options.showReportedValue ? `; ${fmtCurrency(row.reportedValue)} reported award value` : "";
    return `<button class="bar-row${options.showReportedValue ? " dual-metric" : ""}" type="button" data-chart-index="${index}" aria-label="${escapeHtml(displayLabel)}: ${escapeHtml(displayValue + ariaSecondary)}. View records.">
      <span class="bar-label" title="${escapeHtml(displayLabel)}">${escapeHtml(displayLabel)}</span>
      <span class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:${width.toFixed(2)}%"></span></span>
      <span class="bar-value">${escapeHtml(displayValue)}${secondaryValue}</span>
    </button>`;
  }).join("")}</div>`;
  $$("[data-chart-index]", container).forEach((button) => {
    button.addEventListener("click", () => {
      const row = rows[Number(button.dataset.chartIndex)];
      if (options.onSelect) options.onSelect(row);
    });
  });
}

function recordForItem(item) {
  if (item.id) return item;
  return recordById.get(item.representative_record_id) || null;
}

function uniqueRecordsForItems(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const record = recordForItem(item);
    if (record && !seen.has(record.id)) {
      seen.add(record.id);
      result.push(record);
    }
  }
  return result;
}

function renderDashboard() {
  const filteredAwardRows = filteredAwards();
  const filteredRecordRows = filteredRecords();
  const recipientRows = localFirstNationsAwards();
  $("#kpi-contracts").textContent = fmtNumber(filteredAwardRows.length);
  $("#kpi-vendors").textContent = fmtNumber(new Set(filteredAwardRows.map((item) => item.funded_entity)).size);
  $("#kpi-recipients").textContent = fmtNumber(new Set(recipientRows.map((item) => item.funded_entity)).size);
  $("#kpi-records").textContent = fmtNumber(filteredRecordRows.length);
  $("#filter-status").textContent = `${fmtNumber(filteredAwardRows.length)} funding awards to ${fmtNumber(new Set(filteredAwardRows.map((item) => item.funded_entity)).size)} organizations match the filters.`;

  const roleFilteredAwards = fundedOrganizationAwards();
  const vendorData = group(
    roleFilteredAwards,
    (item) => item.funded_entity || "Unknown funded organization",
    state.awardMetric,
    (item) => reportedValueEligible(item, "funding_awards"),
  );
  const organizationQuery = state.organizationSearch.trim().toLowerCase();
  const visibleVendorData = organizationQuery
    ? vendorData.filter((row) => row.label.toLowerCase().includes(organizationQuery))
    : vendorData;
  $("#vendor-subtitle").textContent = state.awardMetric === "count"
    ? "Ranked by number of distinct funding awards"
    : "Ranked by source-supported representative award value";
  $("#vendor-note").textContent = organizationQuery
    ? (visibleVendorData.length
      ? `Showing ${fmtNumber(visibleVendorData.length)} matching organization${visibleVendorData.length === 1 ? "" : "s"} in the current confidence and climate selection.`
      : `No matching organization is visible in this selection. If it is a climate candidate, choose “Include candidate climate awards”.`)
    : (vendorData.length > 15
      ? `Showing the top 15 of ${fmtNumber(vendorData.length)} funded organizations. Use the lookup to search the full set.`
      : `Showing all ${fmtNumber(vendorData.length)} funded organizations in this selection.`);
  renderBarChart("vendor-chart", visibleVendorData, {
    title: state.awardMetric === "count" ? "Largest funded organizations by distinct awards" : "Largest funded organizations by representative award value",
    metric: state.awardMetric,
    limit: organizationQuery ? Math.max(visibleVendorData.length, 1) : 15,
    onSelect: (row) => openRecords(row.label, uniqueRecordsForItems(row.items), `${row.items.length} distinct funding award${row.items.length === 1 ? "" : "s"}`),
  });

  const recipientData = group(
    recipientRows,
    (item) => item.funded_entity || "Unknown recipient",
    state.recipientMetric,
    (item) => reportedValueEligible(item, "funding_awards"),
  );
  renderBarChart("recipient-chart", recipientData, {
    title: state.recipientMetric === "count" ? "Local and First Nations recipients by awards" : "Local and First Nations recipients by representative award value",
    metric: state.recipientMetric,
    onSelect: (row) => openRecords(row.label, uniqueRecordsForItems(row.items), "Provincial climate funding award evidence"),
  });
  $("#recipient-note").textContent = recipientData.length > 15
    ? `Showing the top 15 of ${fmtNumber(recipientData.length)} local and First Nations recipients. General payment controls remain excluded.`
    : `Showing all ${fmtNumber(recipientData.length)} identified local and First Nations recipients. General payment controls remain excluded.`;

  renderActivity();
  renderResearch();
  renderTime();
  renderOrganizations();
  updateUrl();
}

function renderActivity() {
  const items = itemsForLayer(state.activityLayer);
  const data = groupCountAndValue(items, (item) => item.delivery_phase, state.activityLayer);
  $("#delivery-subtitle").textContent = state.activityMetric === "count"
    ? `Number of ${stageLabel(state.activityLayer)}`
    : `Sum of representative reported value for ${stageLabel(state.activityLayer)}`;
  $("#delivery-note").textContent = dualMetricCoverageNote(items, state.activityLayer);
  renderBarChart("delivery-chart", rowsForMetric(data, state.activityMetric), {
    title: `Delivery phase of ${stageLabel(state.activityLayer)} by ${state.activityMetric === "count" ? "count" : "reported award value"}`,
    metric: state.activityMetric,
    onSelect: (row) => openRecords(row.label, uniqueRecordsForItems(row.items), `${stageLabel(state.activityLayer)} classified as ${row.label.toLowerCase()}`),
  });
}

function renderResearch() {
  const analysis = itemsForLayer(state.activityLayer).filter((item) => item.delivery_phase === "Analysis");
  const data = groupCountAndValue(analysis, (item) => item.issue_area, state.activityLayer);
  $("#research-note").textContent = dualMetricCoverageNote(analysis, state.activityLayer);
  renderBarChart("research-chart", rowsForMetric(data, state.researchMetric), {
    title: `Issue areas within analysis by ${state.researchMetric === "count" ? "count" : "reported award value"}: ${stageLabel(state.activityLayer)}`,
    metric: state.researchMetric,
    onSelect: (row) => openRecords(row.label, uniqueRecordsForItems(row.items), `Analysis records about ${row.label.toLowerCase()}`),
  });
}

function renderTime() {
  const items = itemsForLayer(state.timeLayer);
  const data = groupCountAndValue(items, (item) => item.fy, state.timeLayer).sort((a, b) => {
    if (a.label === "Unknown FY") return 1;
    if (b.label === "Unknown FY") return -1;
    return Number.parseInt(a.label, 10) - Number.parseInt(b.label, 10);
  });
  $("#time-note").textContent = dualMetricCoverageNote(items, state.timeLayer);
  renderBarChart("time-chart", rowsForMetric(data, state.timeMetric), {
    title: `${stageLabel(state.timeLayer)} by fiscal year and ${state.timeMetric === "count" ? "count" : "reported award value"}`,
    metric: state.timeMetric,
    preserveOrder: true,
    labelFormatter: fyLabel,
    onSelect: (row) => openRecords(fyLabel(row.label), uniqueRecordsForItems(row.items), stageLabel(state.timeLayer)),
  });
}

function renderOrganizations() {
  const items = itemsForLayer(state.organizationLayer);
  const data = groupCountAndValue(items, (item) => item.org || "Government of British Columbia / ministry not identified", state.organizationLayer);
  $("#organization-note").textContent = dualMetricCoverageNote(items, state.organizationLayer);
  renderBarChart("organization-chart", rowsForMetric(data, state.organizationMetric), {
    title: `${stageLabel(state.organizationLayer)} by government or ministry and ${state.organizationMetric === "count" ? "count" : "reported award value"}`,
    metric: state.organizationMetric,
    onSelect: (row) => openRecords(row.label, uniqueRecordsForItems(row.items), stageLabel(state.organizationLayer)),
  });
}

function openRecords(title, selected, subtitle = "") {
  currentDialogRecords = selected;
  $("#records-dialog-title").textContent = title;
  $("#records-dialog-subtitle").textContent = subtitle;
  $("#record-search").value = "";
  renderRecordList(selected);
  $("#records-dialog").showModal();
}

function renderRecordList(selected) {
  const list = $("#record-list");
  const visible = selected.slice(0, 250);
  $("#record-result-count").textContent = selected.length > 250
    ? `Showing 250 of ${fmtNumber(selected.length)}`
    : `${fmtNumber(selected.length)} record${selected.length === 1 ? "" : "s"}`;
  if (!visible.length) {
    list.innerHTML = `<p class="empty-chart">No records match this search.</p>`;
    return;
  }
  list.innerHTML = visible.map((record) => {
    const linkedAward = awardByRecordId.get(record.id);
    const party = linkedAward?.funded_entity || record.vendor || record.counterparty || record.org || "Party not identified";
    const amount = record.amount === null ? "Amount not disclosed" : fmtCurrency(record.amount);
    return `<button class="record-item" type="button" data-record-id="${escapeHtml(record.id)}">
      <span>
        <h3>${escapeHtml(record.title)}</h3>
        <span class="record-meta">
          <span>${escapeHtml(party)}</span><span>${escapeHtml(fyLabel(record.fy))}</span>
          <span>${escapeHtml(stageLabel(record.stage_group))}</span><span>${escapeHtml(record.delivery_phase)}</span>
        </span>
      </span>
      <span class="record-amount">${escapeHtml(amount)}<small>${escapeHtml(record.amount_semantics || "amount meaning not stated")}</small></span>
    </button>`;
  }).join("");
  $$('[data-record-id]', list).forEach((button) => {
    button.addEventListener("click", () => showDetail(recordById.get(button.dataset.recordId)));
  });
}

function detailField(label, value) {
  return `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value || "Not stated")}</dd></div>`;
}

function reviewOptionLabel(value) {
  if (!value) return "Keep generated value";
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function reviewSelect(field, label, overrideValue, generatedValue) {
  const values = reviewEditor.vocab[field] || [""];
  const options = values.map((value) => `<option value="${escapeHtml(value)}"${value === (overrideValue || "") ? " selected" : ""}>${escapeHtml(reviewOptionLabel(value))}</option>`).join("");
  return `<label><span>${escapeHtml(label)}</span><select name="${escapeHtml(field)}">${options}</select><small class="generated-value">Generated: ${escapeHtml(generatedValue || "Not stated")}</small></label>`;
}

function committedDecisionMarkup(decision) {
  const fields = Object.entries(decision)
    .filter(([key, value]) => value && !["observation_id", "reviewer", "reviewer_notes", "updated_at"].includes(key))
    .map(([key, value]) => detailField(key.replaceAll("_", " "), String(value).replaceAll("_", " ")))
    .join("");
  return `<section class="review-editor" aria-labelledby="review-editor-title">
    <div class="review-editor-heading">
      <div><h3 id="review-editor-title">Committed review decision</h3><p>This decision is locked in the registry that feeds the generated dashboard. It no longer appears in Pending reviews.</p></div>
      <span class="review-editor-badge">Committed</span>
    </div>
    ${fields ? `<dl class="detail-grid">${fields}</dl>` : ""}
    ${decision.reviewer ? `<p><strong>Reviewer:</strong> ${escapeHtml(decision.reviewer)}</p>` : ""}
    ${decision.reviewer_notes ? `<div class="evidence-block"><h3>Reviewer notes</h3><p>${escapeHtml(decision.reviewer_notes)}</p></div>` : ""}
    <p class="review-save-status">Committed ${escapeHtml(decision.updated_at || "time not recorded")}</p>
  </section>`;
}

function reviewEditorMarkup(record, linkedAward, reviewState) {
  const override = reviewState.values || {};
  if (reviewState.locked) return committedDecisionMarkup(override);
  return `<section class="review-editor" aria-labelledby="review-editor-title">
    <div class="review-editor-heading">
      <div><h3 id="review-editor-title">Commit review decision</h3><p>Blank fields retain the generated classification. Saving commits this decision, removes it from Pending reviews, locks the record and rebuilds the static dashboard.</p></div>
      <span class="review-editor-badge">Local only</span>
    </div>
    <form id="review-editor-form">
      <div class="review-form-grid">
        ${reviewSelect("include_decision", "Dashboard inclusion", override.include_decision, record.review_inclusion || "included")}
        ${reviewSelect("climate_scope", "Climate domain", override.climate_scope, record.climate_scope)}
        ${reviewSelect("adaptation_class", "Adaptation classification", override.adaptation_class, record.adaptation_class)}
        ${reviewSelect("mitigation_class", "Mitigation classification", override.mitigation_class, record.mitigation_class)}
        ${reviewSelect("delivery_phase", "Delivery phase", override.delivery_phase, record.delivery_phase)}
        ${reviewSelect("issue_area", "Issue area", override.issue_area, record.issue_area)}
        ${reviewSelect("awardee_role", "Awardee role", override.awardee_role, linkedAward?.awardee_role)}
        ${reviewSelect("review_status", "Review status", override.review_status, record.review_status)}
        ${reviewSelect("purpose_confidence", "Purpose confidence", override.purpose_confidence, record.purpose_confidence)}
        ${reviewSelect("financial_confidence", "Financial confidence", override.financial_confidence, record.financial_confidence)}
        ${reviewSelect("data_confidence", "Data confidence", override.data_confidence, record.data_confidence)}
        <label><span>Reviewer</span><input type="text" name="reviewer" maxlength="120" value="${escapeHtml(override.reviewer || "")}" placeholder="Name or initials"></label>
        <label class="full-row"><span>Reviewer notes</span><textarea name="reviewer_notes" maxlength="4000" placeholder="Why is this correction needed?">${escapeHtml(override.reviewer_notes || "")}</textarea></label>
      </div>
      <div class="review-form-actions">
        <span class="review-save-status" id="review-save-status">Not yet committed</span>
        <div><button class="primary-button" type="submit">Save decision</button></div>
      </div>
    </form>
  </section>`;
}

async function fetchReviewRecord(observationId) {
  if (!reviewEditor.enabled) return { values: {}, locked: false };
  const response = await fetch(`/api/review/record/${encodeURIComponent(observationId)}`, { cache: "no-store" });
  if (!response.ok) throw new Error("The local review registry could not be loaded.");
  const payload = await response.json();
  return {
    values: payload.locked ? (payload.decision || {}) : (payload.override || {}),
    locked: Boolean(payload.locked),
  };
}

async function saveReviewDecision(record, revision, form) {
  const status = $("#review-save-status");
  const submit = form.querySelector('[type="submit"]');
  status.textContent = "Committing decision and rebuilding…";
  submit.disabled = true;
  const values = {};
  for (const [key, value] of new FormData(form).entries()) values[key] = String(value);
  try {
    const response = await fetch(`/api/review/record/${encodeURIComponent(record.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision, values }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "The review edit could not be saved.");
    showToast("Decision committed, locked and removed from Pending reviews.");
    window.setTimeout(() => window.location.reload(), 650);
  } catch (error) {
    status.textContent = error.message;
    submit.disabled = false;
  }
}

function bindReviewEditor(record, reviewState) {
  if (reviewState.locked) return;
  const form = $("#review-editor-form");
  if (!form) return;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    saveReviewDecision(record, reviewState.values?.updated_at || "", form);
  });
}

async function hydrateRecord(record) {
  if (!record) return null;
  const bucket = record.id.slice(-1).toLowerCase();
  if (!detailBuckets.has(bucket)) {
    const response = await fetch(`data/details/${bucket}.json`);
    if (!response.ok) throw new Error(`Evidence detail bucket ${bucket} could not be loaded.`);
    detailBuckets.set(bucket, await response.json());
  }
  return { ...record, ...(detailBuckets.get(bucket)[record.id] || {}) };
}

async function showDetail(coreRecord) {
  if (!coreRecord) return;
  let record = coreRecord;
  try {
    record = await hydrateRecord(coreRecord);
  } catch (error) {
    console.error(error);
    showToast("The extended evidence fields could not be loaded; core record fields are still shown.");
  }
  const linkedAward = awardByRecordId.get(record.id) || (record.contract ? awardById.get(record.contract) : null);
  let reviewState = { values: {}, locked: false };
  if (reviewEditor.enabled) {
    try {
      reviewState = await fetchReviewRecord(record.id);
    } catch (error) {
      console.error(error);
      showToast(error.message);
    }
  }
  const amount = record.amount === null ? "Not disclosed" : fmtCurrency(record.amount);
  const sourceLink = record.source_url
    ? `<a class="source-link" href="${escapeHtml(record.source_url)}" target="_blank" rel="noopener noreferrer">Open source document</a>`
    : "";
  $("#detail-dialog-title").textContent = record.title;
  $("#detail-content").innerHTML = `
    <div class="detail-summary">
      <h3>${escapeHtml(linkedAward?.funded_entity || record.vendor || record.counterparty || record.org || "Party not identified")}</h3>
      <p>${escapeHtml(record.description || record.category || "No additional description was captured.")}</p>
    </div>
    <dl class="detail-grid">
      ${detailField("Observation ID", record.id)}
      ${detailField("Award / reference", linkedAward?.award_id || record.contract || record.ref)}
      ${detailField("Award instrument", linkedAward?.instrument_type?.replaceAll("_", " "))}
      ${detailField("Awardee role", linkedAward?.awardee_role?.replaceAll("_", " "))}
      ${detailField("Fiscal year", fyLabel(record.fy))}
      ${detailField("Amount", amount)}
      ${detailField("Financial stage", `${stageLabel(record.stage_group)} · ${record.stage}`)}
      ${detailField("Amount meaning", record.amount_semantics)}
      ${detailField("Climate domain", record.climate_label)}
      ${detailField("Delivery phase", record.delivery_phase)}
      ${detailField("Issue area", record.issue_area)}
      ${detailField("Government / ministry", record.org)}
      ${detailField("Recipient / counterparty", record.counterparty)}
      ${detailField("Source payee / vendor field", record.vendor)}
      ${detailField("Purpose confidence", record.purpose_confidence)}
      ${detailField("Financial confidence", record.financial_confidence)}
      ${detailField("Data confidence", record.data_confidence)}
      ${detailField("Review status", `${record.review_tier} · ${record.review_status}`)}
      ${detailField("Flow level", record.flow_level)}
      ${detailField("Linked observations", linkedAward ? linkedAward.record_ids.length : 1)}
      ${detailField("Source family", record.source_family)}
      ${detailField("Source locator", record.source_locator)}
    </dl>
    ${record.evidence ? `<div class="evidence-block"><h3>Evidence excerpt</h3><p>${escapeHtml(record.evidence)}</p></div>` : ""}
    ${record.notes ? `<div class="evidence-block"><h3>Notes</h3><p>${escapeHtml(record.notes)}</p></div>` : ""}
    ${sourceLink}
    ${reviewEditor.enabled ? reviewEditorMarkup(record, linkedAward, reviewState) : ""}`;
  if (reviewEditor.enabled) bindReviewEditor(record, reviewState);
  $("#detail-dialog").showModal();
}

function filteredContextRecords(context) {
  if (context === "vendors") return uniqueRecordsForItems(fundedOrganizationAwards());
  if (context === "recipients") return uniqueRecordsForItems(localFirstNationsAwards());
  if (context === "delivery" || context === "research") {
    const items = itemsForLayer(state.activityLayer);
    return uniqueRecordsForItems(context === "research" ? items.filter((item) => item.delivery_phase === "Analysis") : items);
  }
  if (context === "time") return uniqueRecordsForItems(itemsForLayer(state.timeLayer));
  if (context === "organizations") return uniqueRecordsForItems(itemsForLayer(state.organizationLayer));
  return filteredRecords();
}

function makeChartSvg(snapshot) {
  const width = 1400;
  const hasSecondary = snapshot.data.some((row) => Number.isFinite(row.reportedValue));
  const rowHeight = hasSecondary ? 68 : 58;
  const top = 120;
  const left = 430;
  const right = hasSecondary ? 245 : 150;
  const height = Math.max(360, top + snapshot.data.length * rowHeight + 90);
  const max = Math.max(...snapshot.data.map((row) => row.value), 1);
  const palette = ["#00B5EB", "#546440", "#E9701E", "#573042"];
  const rows = snapshot.data.map((row, index) => {
    const y = top + index * rowHeight;
    const barWidth = Math.max(4, ((width - left - right) * row.value) / max);
    const value = snapshot.metric === "value" ? fmtCurrency(row.value, true) : fmtNumber(row.value);
    const secondary = hasSecondary ? fmtCurrency(row.reportedValue, true) : "";
    const label = row.label.length > 46 ? `${row.label.slice(0, 43)}…` : row.label;
    return `<text x="40" y="${y + 24}" font-size="24" fill="#071D28">${escapeXml(label)}</text>
      <rect x="${left}" y="${y}" width="${width - left - right}" height="30" rx="15" fill="#E6EEF1"/>
      <rect x="${left}" y="${y}" width="${barWidth}" height="30" rx="15" fill="${palette[index % palette.length]}"/>
      <text x="${width - 35}" y="${y + 19}" font-size="22" text-anchor="end" fill="#071D28">${escapeXml(value)}</text>
      ${hasSecondary ? `<text x="${width - 35}" y="${y + 43}" font-size="16" text-anchor="end" fill="#50636C">${escapeXml(secondary)} reported value</text>` : ""}`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#FFFFFF"/>
    <rect width="100%" height="18" fill="#00B5EB"/>
    <text x="40" y="70" font-family="Arial, sans-serif" font-size="34" font-weight="700" fill="#003249">${escapeXml(snapshot.title)}</text>
    <g font-family="Arial, sans-serif">${rows}</g>
    <text x="40" y="${height - 28}" font-family="Arial, sans-serif" font-size="18" fill="#50636C">BC Climate Financial Activity Explorer · fiscal-year and confidence filters applied</text>
  </svg>`;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadChart(id, format) {
  const snapshot = chartSnapshots[id];
  if (!snapshot || !snapshot.data.length) {
    showToast("There is no chart data to download.");
    return;
  }
  const svg = makeChartSvg(snapshot);
  const filename = `${id}-${state.fy === "all" ? "all-fiscal-years" : `fy-${state.fy.replace("/", "-")}`}`;
  if (format === "svg") {
    downloadBlob(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }), `${filename}.svg`);
    return;
  }
  const imageUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
  const image = new Image();
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    URL.revokeObjectURL(imageUrl);
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${filename}.png`);
    }, "image/png");
  };
  image.onerror = () => {
    URL.revokeObjectURL(imageUrl);
    showToast("PNG generation failed. The SVG download remains available.");
  };
  image.src = imageUrl;
}

function updateUrl() {
  const params = new URLSearchParams();
  if (state.climate !== "all_positive") params.set("climate", state.climate);
  if (state.fy !== "all") params.set("fy", state.fy);
  if (state.confidence !== "high") params.set("confidence", state.confidence);
  const query = params.toString();
  history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
}

function restoreUrlState() {
  const params = new URLSearchParams(location.search);
  if (["adaptation", "mitigation", "adaptation_and_mitigation"].includes(params.get("climate"))) state.climate = params.get("climate");
  if (params.get("fy")) state.fy = params.get("fy");
  if (params.get("confidence") === "all") state.confidence = "all";
}

async function loadReviewStatus() {
  try {
    const response = await fetch("/api/review/status", { cache: "no-store" });
    if (!response.ok) return;
    reviewEditor = await response.json();
    if (!reviewEditor.enabled) return;
    $("#review-registry-button").hidden = false;
    $("#review-override-count").textContent = fmtNumber(reviewEditor.pending_count ?? reviewEditor.override_count);
  } catch (_error) {
    // Static GitHub Pages intentionally has no review API.
  }
}

async function openReviewRegistry() {
  const dialog = $("#review-registry-dialog");
  const list = $("#review-registry-list");
  list.innerHTML = `<p class="empty-chart">Loading pending reviews…</p>`;
  dialog.showModal();
  try {
    const response = await fetch("/api/review/overrides", { cache: "no-store" });
    if (!response.ok) throw new Error("The review registry could not be loaded.");
    const payload = await response.json();
    const rows = payload.overrides || [];
    $("#review-registry-summary").textContent = `${fmtNumber(rows.length)} pending review${rows.length === 1 ? "" : "s"}. Saving a decision commits and removes it from this list. ${fmtNumber(reviewEditor.committed_count || 0)} decisions are already locked.`;
    if (!rows.length) {
      list.innerHTML = `<p class="empty-chart">No pending reviews.</p>`;
      return;
    }
    list.innerHTML = rows.map((row, index) => {
      const record = recordById.get(row.observation_id);
      const changed = Object.entries(row)
        .filter(([key, value]) => value && !["observation_id", "reviewer", "reviewer_notes", "updated_at"].includes(key))
        .map(([key]) => key.replaceAll("_", " "));
      return `<article class="review-registry-item">
        <div><h3>${escapeHtml(record?.title || row.observation_id)}</h3><p>${escapeHtml(row.observation_id)} · ${escapeHtml(row.updated_at || "time not recorded")}</p><p>${escapeHtml(changed.join(", ") || "Notes only")}${row.reviewer ? ` · ${escapeHtml(row.reviewer)}` : ""}</p></div>
        <div class="review-registry-actions">${record ? `<button class="secondary-button" type="button" data-open-review-record="${escapeHtml(row.observation_id)}">Open</button>` : ""}</div>
      </article>`;
    }).join("");
    $$('[data-open-review-record]', list).forEach((button) => button.addEventListener("click", () => {
      dialog.close();
      showDetail(recordById.get(button.dataset.openReviewRecord));
    }));
  } catch (error) {
    list.innerHTML = `<p class="empty-chart">${escapeHtml(error.message)}</p>`;
  }
}

function bindControls() {
  $("#climate-filter").addEventListener("change", (event) => { state.climate = event.target.value; renderDashboard(); });
  $("#fy-filter").addEventListener("change", (event) => { state.fy = event.target.value; renderDashboard(); });
  $("#confidence-filter").addEventListener("change", (event) => { state.confidence = event.target.value; renderDashboard(); });
  $("#activity-layer").addEventListener("change", (event) => { state.activityLayer = event.target.value; renderActivity(); renderResearch(); });
  $("#time-layer").addEventListener("change", (event) => { state.timeLayer = event.target.value; renderTime(); });
  $("#organization-layer").addEventListener("change", (event) => { state.organizationLayer = event.target.value; renderOrganizations(); });
  $$('[data-chart-metric]').forEach((button) => {
    button.addEventListener("click", () => {
      const section = button.dataset.chartMetric;
      const metric = button.dataset.metric;
      state[`${section}Metric`] = metric;
      $$(`[data-chart-metric="${section}"]`).forEach((item) => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      if (section === "activity") renderActivity();
      if (section === "research") renderResearch();
      if (section === "time") renderTime();
      if (section === "organization") renderOrganizations();
    });
  });
  $$('[data-award-metric]').forEach((button) => {
    button.addEventListener("click", () => {
      state.awardMetric = button.dataset.awardMetric;
      $$('[data-award-metric]').forEach((item) => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      renderDashboard();
    });
  });
  $("#funded-organization-search").addEventListener("input", (event) => {
    state.organizationSearch = event.target.value;
    renderDashboard();
  });
  $$('[data-recipient-metric]').forEach((button) => {
    button.addEventListener("click", () => {
      state.recipientMetric = button.dataset.recipientMetric;
      $$('[data-recipient-metric]').forEach((item) => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      renderDashboard();
    });
  });
  $("#reset-filters").addEventListener("click", () => {
    Object.assign(state, { climate: "all_positive", fy: "all", confidence: "high" });
    $("#climate-filter").value = state.climate;
    $("#fy-filter").value = state.fy;
    $("#confidence-filter").value = state.confidence;
    renderDashboard();
  });
  $$('[data-open-records]').forEach((button) => {
    button.addEventListener("click", () => {
      const context = button.dataset.openRecords;
      const contextTitles = {
        vendors: "Filtered funding award records", recipients: "Local and First Nations award records", delivery: "Filtered activity records",
        research: "Filtered analysis records", time: "Filtered fiscal-year records", organizations: "Filtered organization records",
      };
      openRecords(contextTitles[context], filteredContextRecords(context), "Open a record for its source and confidence fields.");
    });
  });
  $("#browse-all").addEventListener("click", () => openRecords("All filtered source observations", filteredRecords(), "Current dashboard filters applied"));
  $("#record-search").addEventListener("input", (event) => {
    const query = event.target.value.trim().toLowerCase();
    const selected = query
      ? currentDialogRecords.filter((record) => [record.title, record.vendor, record.counterparty, record.org, record.contract, record.category].some((value) => String(value || "").toLowerCase().includes(query)))
      : currentDialogRecords;
    renderRecordList(selected);
  });
  $$('[data-close-dialog]').forEach((button) => button.addEventListener("click", () => $(`#${button.dataset.closeDialog}`).close()));
  $("#methodology-button").addEventListener("click", () => $("#methodology-dialog").showModal());
  $("#review-registry-button").addEventListener("click", openReviewRegistry);
  $$('[data-download-chart]').forEach((button) => button.addEventListener("click", () => downloadChart(button.dataset.downloadChart, button.dataset.format)));
}

async function load() {
  try {
    restoreUrlState();
    const [manifestResponse, recordsResponse, awardsResponse] = await Promise.all([
      fetch("data/manifest.json"), fetch("data/records.json"), fetch("data/awards.json"),
    ]);
    if (!manifestResponse.ok || !recordsResponse.ok || !awardsResponse.ok) throw new Error("One or more dashboard data files could not be loaded.");
    [manifest, records, awards] = await Promise.all([manifestResponse.json(), recordsResponse.json(), awardsResponse.json()]);
    await loadReviewStatus();
    recordById = new Map(records.map((record) => [record.id, record]));
    awardById = new Map(awards.map((award) => [award.award_id, award]));
    awardByRecordId = new Map();
    for (const award of awards) for (const recordId of award.record_ids) awardByRecordId.set(recordId, award);
    const years = [...new Set([...records.map((item) => item.fy), ...awards.map((item) => item.fy)])]
      .filter((value) => value !== "Unknown FY")
      .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
    const fySelect = $("#fy-filter");
    for (const year of years) fySelect.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(year)}">${escapeHtml(fyLabel(year))}</option>`);
    if (years.includes(state.fy)) fySelect.value = state.fy;
    else state.fy = "all";
    $("#climate-filter").value = state.climate;
    $("#confidence-filter").value = state.confidence;
    const generated = new Date(manifest.generated_at);
    const generatedText = Number.isNaN(generated.valueOf()) ? manifest.generated_at : generated.toLocaleDateString("en-CA", { year: "numeric", month: "long", day: "numeric" });
    $("#dataset-version").textContent = `Dataset generated ${generatedText} · ${fmtNumber(manifest.master_observation_count)} master observations`;
    bindControls();
    renderDashboard();
  } catch (error) {
    console.error(error);
    $("#filter-status").textContent = location.protocol === "file:"
      ? "The dashboard data cannot load from a file:// URL. Serve this folder locally or open it through GitHub Pages."
      : `Dashboard data failed to load: ${error.message}`;
    $$(".chart").forEach((chart) => { chart.innerHTML = `<p class="empty-chart">Dashboard data could not be loaded.</p>`; });
  }
}

load();
