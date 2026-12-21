# Retired data retention

The legacy browser forecast journal used the local-storage key `trend-forecast-journal-v1`.

The retired forecast engine, journal UI, scorecards, chart overlays, validation report and related code have been removed. This removal does **not** clear, overwrite, or migrate that browser key. Any existing value remains in the browser profile where it was created, unless the user or browser separately clears site data.

The new short-term signal ledger and paper portfolio use separate local SQLite databases. They do not import or rewrite the legacy browser journal.

Do not add automatic deletion or migration of `trend-forecast-journal-v1`. If historical archive export is needed later, implement it as an explicit read-only export with user confirmation.
