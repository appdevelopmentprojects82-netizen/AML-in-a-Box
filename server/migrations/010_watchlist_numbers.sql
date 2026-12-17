-- Every internal watchlist entry gets a number per organisation (shown as WL00001, WL00002, ...). Existing entries are numbered in the order they were added.
ALTER TABLE m04_watchlist ADD COLUMN number INTEGER;
UPDATE m04_watchlist SET number = (SELECT COUNT(*) FROM m04_watchlist w2 WHERE w2.org_id = m04_watchlist.org_id AND w2.rowid <= m04_watchlist.rowid);
CREATE UNIQUE INDEX idx_m04_watchlist_number ON m04_watchlist(org_id, number);
