-- A goAML report that was never submitted can be deleted permanently by its maker. Saved versions of anything that was ever
-- submitted stay immutable.
DROP TRIGGER m07_revisions_no_delete;
CREATE TRIGGER m07_revisions_no_delete BEFORE DELETE ON m07_report_revisions
WHEN NOT EXISTS (SELECT 1 FROM m07_reports r WHERE r.id = OLD.report_id AND r.status = 'DRAFT' AND r.submitted_at IS NULL)
BEGIN SELECT RAISE(ABORT, 'saved report versions are immutable'); END;
