# Source PDFs (input folder)

Drop the manually downloaded Kenya Law PDFs here, then run:

```bash
pnpm pdf:convert
```

The converter writes **draft** markdown to `corpus/drafts/` and prints a review
report. It never writes to the database and never scrapes Kenya Law. The
drafts folder is gitignored; regenerate it at any time with `pnpm pdf:convert`.

## Rules

- PDFs are gitignored (`*.pdf`); only this README and `manifest.json` are tracked.
- Edit `manifest.json` to set the official title, source type, Kenya Law URL,
  tags and `last_verified` for each file. The converter falls back to filename
  inference when an entry is missing.
- Review every draft for OCR errors, heading placement and citation accuracy.
  Fill `last_verified` only after checking the provision against the current
  Kenya Law text.
- Move a reviewed file from `corpus/drafts/` into `corpus/` before running
  `pnpm ingest`. The ingest CLI only reads top-level `corpus/*.md`, so drafts
  cannot reach the live chat UI accidentally.

## Current files

| PDF | Confirmed act |
|---|---|
| `The_Constitution_of_Kenya_2010.pdf` | Constitution of Kenya, 2010 |
| `NPS Act Revised 2014.pdf` | National Police Service Act, 2011 (Cap. 84) |
| `Traffic Act CAP 403.pdf` | Traffic Act (Cap. 403) |
| `Criminal procedure act.pdf` | Criminal Procedure Code Act (Cap. 75) |
