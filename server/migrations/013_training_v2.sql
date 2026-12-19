-- Training Records v2: a due date and a delivery channel are captured. The existing "training_date" column now holds the
-- date the training was completed. "line_manager" and "source" stay in the table for the records already held (the table
-- is append-only) but are no longer asked for or shown.
ALTER TABLE m11_training ADD COLUMN due_date TEXT;            -- yyyy-mm-dd, optional
ALTER TABLE m11_training ADD COLUMN delivery_channel TEXT;    -- FACE_TO_FACE | ONLINE (null on older records)
