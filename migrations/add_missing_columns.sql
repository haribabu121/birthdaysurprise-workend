-- Add missing columns for admin management functionality

-- Add likes column to memory_lane_items
ALTER TABLE memory_lane_items ADD COLUMN likes INT DEFAULT 0;

-- Add views column to guest_messages  
ALTER TABLE guest_messages ADD COLUMN views INT DEFAULT 0;

-- Add sender_name column to guest_messages (for tracking who sent the message)
ALTER TABLE guest_messages ADD COLUMN sender_name VARCHAR(100);

-- Add updated_at column to guest_messages
ALTER TABLE guest_messages ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP;
