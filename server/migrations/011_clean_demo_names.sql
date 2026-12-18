-- Display names no longer carry a "(demo)" suffix.
UPDATE users SET display_name = TRIM(REPLACE(display_name, ' (demo)', '')) WHERE display_name LIKE '% (demo)%';
