# BC Climate Financial Activity Explorer

This folder is a buildless static site suitable for GitHub Pages. It uses only
relative paths and does not require Node.js, a package manager, a backend, or an
external chart library.

## Refresh the data

From the `adaptation_spending_db` project folder:

```powershell
py -3 src\build_dashboard_data.py
```

The builder reads:

`outputs/master/consolidated_climate_financial_activity.csv`

It then applies `outputs/tagging/climate_tagging_safe_overlay.csv` as the
dashboard's deterministic climate-scope layer. Local human-review overrides in
`data/dashboard_review_overrides.csv` are applied last and therefore take
precedence. The consolidated source master remains unchanged.

The builder also applies `outputs/issue_area/issue_area_safe_overlay.csv` to
otherwise-unspecified analysis records. Its versioned rules are stored in
`config/issue_area_rules.json`; generic records without a subject signal remain
`Unspecified climate issue`.

Activity and delivery phase uses `outputs/delivery_phase/delivery_phase_safe_overlay.csv`, generated
from the versioned rules in `config/delivery_phase_rules.json`. Delivery phase is applied before issue
area, and local human overrides remain the final authority.

and regenerates:

- `dashboard/data/manifest.json`
- `dashboard/data/summary.json`
- `dashboard/data/records.json`
- `dashboard/data/contracts.json`
- `dashboard/data/awards.json`
- `dashboard/docs/vendor_alias_review.csv`

The dashboard's primary unit is a funding award. Procurement contracts, grants
and contribution agreements are analyzed together; instrument type remains
available in record details. Municipalities, regional districts and First
Nations are classified as recipients even when a source disclosure stores the
name in a vendor field.

Suggested contractor aliases are review-only. They are not applied to dashboard
totals.

## Preview locally

Browsers block JSON loading when `index.html` is opened directly with a
`file://` URL. Serve the folder over HTTP instead:

```powershell
py -3 -m http.server 8765 --directory dashboard
```

Then open `http://127.0.0.1:8765/`.

## Publish with GitHub Pages

Publish the contents of this `dashboard` folder as the Pages source, or copy
the folder contents to the root of a Pages repository. Keep the relative
`assets/`, `data/`, and `docs/` paths unchanged.

The site is intentionally read-only. Chart downloads are available as PNG and
SVG; no source-flagging or write-back service is included.

