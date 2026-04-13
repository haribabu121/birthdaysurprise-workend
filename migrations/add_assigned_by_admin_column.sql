-- Add assigned_by_admin column to birthday_events table
ALTER TABLE birthday_events ADD COLUMN assigned_by_admin BOOLEAN DEFAULT FALSE;
