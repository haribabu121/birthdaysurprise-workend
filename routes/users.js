const express = require('express');
const multer = require('multer');
const path = require('path');
const { authenticateToken, requireUser, logActivity } = require('../middleware/auth');

const router = express.Router();

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: parseInt(process.env.MAX_FILE_SIZE) || 5 * 1024 * 1024 // 5MB
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);

    if (mimetype && extname) {
      return cb(null, true);
    } else {
      cb(new Error('Only image files are allowed (JPEG, JPG, PNG, GIF, WebP)'));
    }
  }
});

// Get user profile
router.get('/profile', authenticateToken, requireUser, async (req, res) => {
  try {
    const [profiles] = await req.db.execute(
      `SELECT u.id, u.username, u.email, u.role, u.is_verified, u.two_factor_enabled,
        up.first_name, up.last_name, up.phone, up.bio, up.profile_image, up.birth_date, up.preferences
       FROM users u
       LEFT JOIN user_profiles up ON u.id = up.user_id
       WHERE u.id = ?`,
      [req.user.id]
    );

    if (profiles.length === 0) {
      return res.status(404).json({ error: 'Profile not found' });
    }

    res.json(profiles[0]);
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ error: 'Failed to get profile' });
  }
});

// Update user profile
router.put('/profile', authenticateToken, requireUser, async (req, res) => {
  try {
    const { first_name, last_name, phone, bio, birth_date, preferences } = req.body;

    await req.db.execute(
      `UPDATE user_profiles 
       SET first_name = ?, last_name = ?, phone = ?, bio = ?, birth_date = ?, preferences = ?
       WHERE user_id = ?`,
      [first_name, last_name, phone, bio, birth_date, JSON.stringify(preferences || {}), req.user.id]
    );

    await logActivity(req, 'PROFILE_UPDATE', 'User profile updated');

    res.json({ message: 'Profile updated successfully' });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Failed to update profile' });
  }
});

// Upload profile image
router.post('/profile/image', authenticateToken, requireUser, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image file provided' });
    }

    const imageUrl = `/uploads/${req.file.filename}`;

    await req.db.execute(
      'UPDATE user_profiles SET profile_image = ? WHERE user_id = ?',
      [imageUrl, req.user.id]
    );

    await logActivity(req, 'PROFILE_IMAGE_UPDATE', 'Profile image uploaded');

    res.json({ message: 'Profile image uploaded successfully', imageUrl });
  } catch (error) {
    console.error('Upload image error:', error);
    res.status(500).json({ error: 'Failed to upload image' });
  }
});

// Get user events
router.get('/events', authenticateToken, requireUser, async (req, res) => {
  try {
    const [events] = await req.db.execute(
      'SELECT * FROM birthday_events WHERE user_id = ? ORDER BY event_date DESC',
      [req.user.id]
    );

    res.json(events);
  } catch (error) {
    console.error('Get events error:', error);
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Create event
router.post('/events', authenticateToken, requireUser, async (req, res) => {
  try {
    const { title, description, event_date, event_time, location, is_surprise } = req.body;

    const [result] = await req.db.execute(
      `INSERT INTO birthday_events 
       (user_id, title, description, event_date, event_time, location, is_surprise)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.user.id, title, description, event_date, event_time, location, is_surprise]
    );

    await logActivity(req, 'EVENT_CREATE', `Event created: ${title}`);

    res.status(201).json({ message: 'Event created successfully', eventId: result.insertId });
  } catch (error) {
    console.error('Create event error:', error);
    res.status(500).json({ error: 'Failed to create event' });
  }
});

// Update event
router.put('/events/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, event_date, event_time, location, is_surprise, status } = req.body;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    await req.db.execute(
      `UPDATE birthday_events 
       SET title = ?, description = ?, event_date = ?, event_time = ?, location = ?, is_surprise = ?, status = ?
       WHERE id = ?`,
      [title, description, event_date, event_time, location, is_surprise, status, id]
    );

    await logActivity(req, 'EVENT_UPDATE', `Event updated: ${title}`);

    res.json({ message: 'Event updated successfully' });
  } catch (error) {
    console.error('Update event error:', error);
    res.status(500).json({ error: 'Failed to update event' });
  }
});

// Delete event
router.delete('/events/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id, title FROM birthday_events WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    await req.db.execute('DELETE FROM birthday_events WHERE id = ?', [id]);

    await logActivity(req, 'EVENT_DELETE', `Event deleted: ${events[0].title}`);

    res.json({ message: 'Event deleted successfully' });
  } catch (error) {
    console.error('Delete event error:', error);
    res.status(500).json({ error: 'Failed to delete event' });
  }
});

// Get memories
router.get('/memories', authenticateToken, requireUser, async (req, res) => {
  try {
    const [memories] = await req.db.execute(
      `SELECT mli.*, u.username, up.first_name, up.last_name 
       FROM memory_lane_items mli
       LEFT JOIN users u ON mli.user_id = u.id
       LEFT JOIN user_profiles up ON mli.user_id = up.user_id
       WHERE mli.user_id = ? OR mli.assigned_by_admin = TRUE
       ORDER BY mli.memory_date DESC`,
      [req.user.id]
    );

    res.json(memories);
  } catch (error) {
    console.error('Get memories error:', error);
    res.status(500).json({ error: 'Failed to get memories' });
  }
});

// Create memory
router.post('/memories', authenticateToken, requireUser, upload.single('image'), async (req, res) => {
  try {
    const { title, description, memory_date, is_public } = req.body;
    
    const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;

    const [result] = await req.db.execute(
      `INSERT INTO memory_lane_items 
       (user_id, title, description, image_url, memory_date, is_public)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [req.user.id, title, description, imageUrl, memory_date, is_public]
    );

    await logActivity(req, 'MEMORY_CREATE', `Memory created: ${title}`);

    res.status(201).json({ message: 'Memory created successfully', memoryId: result.insertId });
  } catch (error) {
    console.error('Create memory error:', error);
    res.status(500).json({ error: 'Failed to create memory' });
  }
});

// Update memory
router.put('/memories/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, description, memory_date, is_public } = req.body;

    // Check if memory belongs to user
    const [memories] = await req.db.execute(
      'SELECT id FROM memory_lane_items WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (memories.length === 0) {
      return res.status(404).json({ error: 'Memory not found' });
    }

    await req.db.execute(
      `UPDATE memory_lane_items 
       SET title = ?, description = ?, memory_date = ?, is_public = ?
       WHERE id = ?`,
      [title, description, memory_date, is_public, id]
    );

    await logActivity(req, 'MEMORY_UPDATE', `Memory updated: ${title}`);

    res.json({ message: 'Memory updated successfully' });
  } catch (error) {
    console.error('Update memory error:', error);
    res.status(500).json({ error: 'Failed to update memory' });
  }
});

// Delete memory
router.delete('/memories/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if memory belongs to user
    const [memories] = await req.db.execute(
      'SELECT id, title FROM memory_lane_items WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (memories.length === 0) {
      return res.status(404).json({ error: 'Memory not found' });
    }

    await req.db.execute('DELETE FROM memory_lane_items WHERE id = ?', [id]);

    await logActivity(req, 'MEMORY_DELETE', `Memory deleted: ${memories[0].title}`);

    res.json({ message: 'Memory deleted successfully' });
  } catch (error) {
    console.error('Delete memory error:', error);
    res.status(500).json({ error: 'Failed to delete memory' });
  }
});

// Get scavenger hunt items
router.get('/scavenger-hunt/:eventId', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId } = req.params;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const [items] = await req.db.execute(
      'SELECT * FROM scavenger_hunt_items WHERE event_id = ? ORDER BY order_index',
      [eventId]
    );

    res.json(items);
  } catch (error) {
    console.error('Get scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to get scavenger hunt items' });
  }
});

// Create scavenger hunt item
router.post('/scavenger-hunt', authenticateToken, requireUser, async (req, res) => {
  try {
    const { event_id, title, clue, answer, location, order_index } = req.body;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [event_id, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const [result] = await req.db.execute(
      `INSERT INTO scavenger_hunt_items 
       (user_id, event_id, title, clue, answer, location, order_index)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [req.user.id, event_id, title, clue, answer, location, order_index]
    );

    await logActivity(req, 'SCAVENGER_CREATE', `Scavenger item created: ${title}`);

    res.status(201).json({ message: 'Scavenger hunt item created successfully', itemId: result.insertId });
  } catch (error) {
    console.error('Create scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to create scavenger hunt item' });
  }
});

// Update scavenger hunt item
router.put('/scavenger-hunt/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, clue, answer, location, order_index, is_completed } = req.body;

    // Check if item belongs to user
    const [items] = await req.db.execute(
      'SELECT id FROM scavenger_hunt_items WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (items.length === 0) {
      return res.status(404).json({ error: 'Scavenger hunt item not found' });
    }

    await req.db.execute(
      `UPDATE scavenger_hunt_items 
       SET title = ?, clue = ?, answer = ?, location = ?, order_index = ?, is_completed = ?
       WHERE id = ?`,
      [title, clue, answer, location, order_index, is_completed, id]
    );

    await logActivity(req, 'SCAVENGER_UPDATE', `Scavenger item updated: ${title}`);

    res.json({ message: 'Scavenger hunt item updated successfully' });
  } catch (error) {
    console.error('Update scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to update scavenger hunt item' });
  }
});

// Delete scavenger hunt item
router.delete('/scavenger-hunt/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if item belongs to user
    const [items] = await req.db.execute(
      'SELECT id, title FROM scavenger_hunt_items WHERE id = ? AND user_id = ?',
      [id, req.user.id]
    );

    if (items.length === 0) {
      return res.status(404).json({ error: 'Scavenger hunt item not found' });
    }

    await req.db.execute('DELETE FROM scavenger_hunt_items WHERE id = ?', [id]);

    await logActivity(req, 'SCAVENGER_DELETE', `Scavenger item deleted: ${items[0].title}`);

    res.json({ message: 'Scavenger hunt item deleted successfully' });
  } catch (error) {
    console.error('Delete scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to delete scavenger hunt item' });
  }
});

// Get guest messages
router.get('/guest-messages/:eventId', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId } = req.params;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const [messages] = await req.db.execute(
      'SELECT * FROM guest_messages WHERE event_id = ? ORDER BY created_at DESC',
      [eventId]
    );

    res.json(messages);
  } catch (error) {
    console.error('Get guest messages error:', error);
    res.status(500).json({ error: 'Failed to get guest messages' });
  }
});

// Create guest message
router.post('/guest-messages', authenticateToken, requireUser, async (req, res) => {
  try {
    const { event_id, guest_name, guest_email, message } = req.body;

    // Check if event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [event_id, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const [result] = await req.db.execute(
      `INSERT INTO guest_messages 
       (user_id, event_id, guest_name, guest_email, message)
       VALUES (?, ?, ?, ?, ?)`,
      [req.user.id, event_id, guest_name, guest_email, message]
    );

    await logActivity(req, 'GUEST_MESSAGE_CREATE', `Guest message created: ${guest_name}`);

    res.status(201).json({ message: 'Guest message created successfully', messageId: result.insertId });
  } catch (error) {
    console.error('Create guest message error:', error);
    res.status(500).json({ error: 'Failed to create guest message' });
  }
});

module.exports = router;
