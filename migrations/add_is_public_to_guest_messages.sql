-- Add is_public column to guest_messages table
ALTER TABLE guest_messages ADD COLUMN is_public BOOLEAN DEFAULT FALSE;
