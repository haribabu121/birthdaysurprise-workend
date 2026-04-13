const express = require('express');
const { authenticateToken, requireAdmin, logActivity, hashPassword } = require('../middleware/auth');

const router = express.Router();

// Get all users with pagination
router.get('/users', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;
    const search = req.query.search || '';

    let query = `
      SELECT u.id, u.username, u.email, u.role, u.is_active, u.is_verified, 
             u.failed_login_attempts, u.locked_until, u.two_factor_enabled, u.created_at,
             up.first_name, up.last_name, up.phone
      FROM users u
      LEFT JOIN user_profiles up ON u.id = up.user_id
    `;
    
    let countQuery = 'SELECT COUNT(*) as total FROM users u';
    const params = [];

    if (search) {
      query += ' WHERE u.username LIKE ? OR u.email LIKE ? OR up.first_name LIKE ? OR up.last_name LIKE ?';
      countQuery += ' WHERE u.username LIKE ? OR u.email LIKE ?';
      const searchPattern = `%${search}%`;
      params.push(searchPattern, searchPattern, searchPattern, searchPattern);
    }

    query += ' ORDER BY u.created_at DESC LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset);

    const [users] = await req.db.execute(query);
    
    const countParams = search ? [`%${search}%`, `%${search}%`] : [];
    const [countResult] = await req.db.execute(countQuery, countParams);
    const total = countResult[0].total;

    res.json({
      users,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({ error: 'Failed to get users' });
  }
});

// Get single user
router.get('/users/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    const [users] = await req.db.execute(
      `SELECT u.*, up.first_name, up.last_name, up.phone, up.bio, up.profile_image, up.birth_date, up.preferences
       FROM users u
       LEFT JOIN user_profiles up ON u.id = up.user_id
       WHERE u.id = ?`,
      [id]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json(users[0]);
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({ error: 'Failed to get user' });
  }
});

// Update user
router.put('/users/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { username, email, role, is_active, first_name, last_name, phone, bio } = req.body;

    // Check if user exists
    const [existingUsers] = await req.db.execute('SELECT id FROM users WHERE id = ?', [id]);
    if (existingUsers.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    // Update user
    await req.db.execute(
      'UPDATE users SET username = ?, email = ?, role = ?, is_active = ? WHERE id = ?',
      [username, email, role, is_active, id]
    );

    // Update profile
    await req.db.execute(
      `UPDATE user_profiles 
       SET first_name = ?, last_name = ?, phone = ?, bio = ?
       WHERE user_id = ?`,
      [first_name, last_name, phone, bio, id]
    );

    await logActivity(req, 'ADMIN_USER_UPDATE', `Admin updated user: ${username}`);

    res.json({ message: 'User updated successfully' });
  } catch (error) {
    console.error('Update user error:', error);
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ error: 'Username or email already exists' });
    }
    res.status(500).json({ error: 'Failed to update user' });
  }
});

// Delete user
router.delete('/users/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Prevent admin from deleting themselves
    if (parseInt(id) === req.user.id) {
      return res.status(400).json({ error: 'Cannot delete your own account' });
    }

    // Check if user exists
    const [users] = await req.db.execute('SELECT username FROM users WHERE id = ?', [id]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    await req.db.execute('DELETE FROM users WHERE id = ?', [id]);

    await logActivity(req, 'ADMIN_USER_DELETE', `Admin deleted user: ${users[0].username}`);

    res.json({ message: 'User deleted successfully' });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// Block user
router.post('/users/:id/block', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Prevent admin from blocking themselves
    if (parseInt(id) === req.user.id) {
      return res.status(400).json({ error: 'Cannot block your own account' });
    }

    // Check if user exists
    const [users] = await req.db.execute('SELECT username, is_active FROM users WHERE id = ?', [id]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (!users[0].is_active) {
      return res.status(400).json({ error: 'User is already blocked' });
    }

    await req.db.execute('UPDATE users SET is_active = FALSE WHERE id = ?', [id]);

    // Invalidate all sessions for this user
    await req.db.execute('DELETE FROM login_sessions WHERE user_id = ?', [id]);

    await logActivity(req, 'ADMIN_USER_BLOCK', `Admin blocked user: ${users[0].username}`);

    res.json({ message: 'User blocked successfully' });
  } catch (error) {
    console.error('Block user error:', error);
    res.status(500).json({ error: 'Failed to block user' });
  }
});

// Unblock user
router.post('/users/:id/unblock', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if user exists
    const [users] = await req.db.execute('SELECT username, is_active FROM users WHERE id = ?', [id]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (users[0].is_active) {
      return res.status(400).json({ error: 'User is already active' });
    }

    await req.db.execute('UPDATE users SET is_active = TRUE, failed_login_attempts = 0, locked_until = NULL WHERE id = ?', [id]);

    await logActivity(req, 'ADMIN_USER_UNBLOCK', `Admin unblocked user: ${users[0].username}`);

    res.json({ message: 'User unblocked successfully' });
  } catch (error) {
    console.error('Unblock user error:', error);
    res.status(500).json({ error: 'Failed to unblock user' });
  }
});

// Reset user password
router.post('/users/:id/reset-password', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { newPassword } = req.body;

    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long' });
    }

    // Check if user exists
    const [users] = await req.db.execute('SELECT username FROM users WHERE id = ?', [id]);
    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const passwordHash = await hashPassword(newPassword);

    await req.db.execute(
      'UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
      [passwordHash, id]
    );

    // Invalidate all sessions for this user
    await req.db.execute('DELETE FROM login_sessions WHERE user_id = ?', [id]);

    await logActivity(req, 'ADMIN_PASSWORD_RESET', `Admin reset password for user: ${users[0].username}`);

    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Get system statistics
router.get('/stats', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const [userStats] = await req.db.execute(`
      SELECT 
        COUNT(*) as total_users,
        COUNT(CASE WHEN is_active = TRUE THEN 1 END) as active_users,
        COUNT(CASE WHEN is_verified = TRUE THEN 1 END) as verified_users,
        COUNT(CASE WHEN two_factor_enabled = TRUE THEN 1 END) as two_factor_users,
        COUNT(CASE WHEN role = 'admin' THEN 1 END) as admin_users,
        COUNT(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) THEN 1 END) as new_users_week,
        COUNT(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 END) as new_users_month
      FROM users
    `);

    const [eventStats] = await req.db.execute(`
      SELECT 
        COUNT(*) as total_events,
        COUNT(CASE WHEN is_surprise = TRUE THEN 1 END) as surprise_events,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_events,
        COUNT(CASE WHEN event_date >= CURDATE() THEN 1 END) as upcoming_events
      FROM birthday_events
    `);

    const [memoryStats] = await req.db.execute(`
      SELECT 
        COUNT(*) as total_memories,
        COUNT(CASE WHEN is_public = TRUE THEN 1 END) as public_memories,
        COUNT(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 END) as new_memories_month
      FROM memory_lane_items
    `);

    const [scavengerHuntStats] = await req.db.execute(`
      SELECT 
        COUNT(*) as total_clues,
        COUNT(CASE WHEN is_completed = TRUE THEN 1 END) as found_clues,
        COUNT(DISTINCT event_id) as events_with_hunts,
        COUNT(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 END) as new_clues_month
      FROM scavenger_hunt_items
    `);

    const [guestMessageStats] = await req.db.execute(`
      SELECT 
        COUNT(*) as total_messages,
        COUNT(CASE WHEN is_public = TRUE THEN 1 END) as public_messages,
        COUNT(DISTINCT event_id) as events_with_messages,
        COUNT(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 END) as new_messages_month
      FROM guest_messages
    `);

    const [activityStats] = await req.db.execute(`
      SELECT 
        action,
        COUNT(*) as count
      FROM activity_logs 
      WHERE created_at >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
      GROUP BY action
      ORDER BY count DESC
      LIMIT 10
    `);

    res.json({
      users: userStats[0],
      events: eventStats[0],
      memories: memoryStats[0],
      scavengerHunts: scavengerHuntStats[0],
      guestMessages: guestMessageStats[0],
      recentActivity: activityStats
    });
  } catch (error) {
    console.error('Get stats error:', error);
    res.status(500).json({ error: 'Failed to get statistics' });
  }
});

// Get all user memories with pagination
router.get('/memories', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    const [memories] = await req.db.execute(
      'SELECT mli.*, u.username, up.first_name, up.last_name ' +
      'FROM memory_lane_items mli ' +
      'LEFT JOIN users u ON mli.user_id = u.id ' +
      'LEFT JOIN user_profiles up ON mli.user_id = up.user_id ' +
      'ORDER BY mli.created_at DESC ' +
      'LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset)
    );

    const [countResult] = await req.db.execute('SELECT COUNT(*) as total FROM memory_lane_items');
    const total = countResult[0].total;

    res.json({
      memories,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get memories error:', error);
    res.status(500).json({ error: 'Failed to get memories' });
  }
});

// Get all scavenger hunt items with pagination
router.get('/scavenger-hunts', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    const [scavengerHunts] = await req.db.execute(
      'SELECT shi.*, u.username, up.first_name, up.last_name, be.title as event_title ' +
      'FROM scavenger_hunt_items shi ' +
      'LEFT JOIN users u ON shi.user_id = u.id ' +
      'LEFT JOIN user_profiles up ON shi.user_id = up.user_id ' +
      'LEFT JOIN birthday_events be ON shi.event_id = be.id ' +
      'ORDER BY shi.created_at DESC ' +
      'LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset)
    );

    const [countResult] = await req.db.execute('SELECT COUNT(*) as total FROM scavenger_hunt_items');
    const total = countResult[0].total;

    res.json({
      scavengerHunts,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get scavenger hunts error:', error);
    res.status(500).json({ error: 'Failed to get scavenger hunts' });
  }
});

// Get all guest messages with pagination
router.get('/guest-messages', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    const [guestMessages] = await req.db.execute(
      'SELECT gm.*, u.username, up.first_name, up.last_name, be.title as event_title ' +
      'FROM guest_messages gm ' +
      'LEFT JOIN users u ON gm.user_id = u.id ' +
      'LEFT JOIN user_profiles up ON gm.user_id = up.user_id ' +
      'LEFT JOIN birthday_events be ON gm.event_id = be.id ' +
      'ORDER BY gm.created_at DESC ' +
      'LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset)
    );

    const [countResult] = await req.db.execute('SELECT COUNT(*) as total FROM guest_messages');
    const total = countResult[0].total;

    res.json({
      guestMessages,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get guest messages error:', error);
    res.status(500).json({ error: 'Failed to get guest messages' });
  }
});

// Get activity logs
router.get('/activity-logs', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 50;
    const offset = (page - 1) * limit;
    const action = req.query.action || '';

    let query = `
      SELECT al.*, u.username, up.first_name, up.last_name
      FROM activity_logs al
      LEFT JOIN users u ON al.user_id = u.id
      LEFT JOIN user_profiles up ON al.user_id = up.user_id
    `;
    
    let countQuery = 'SELECT COUNT(*) as total FROM activity_logs al';
    const params = [];

    if (action) {
      query += ' WHERE al.action = ?';
      countQuery += ' WHERE al.action = ?';
      params.push(action);
    }

    query += ' ORDER BY al.created_at DESC LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset);

    const [logs] = await req.db.execute(query);
    
    const countParams = action ? [action] : [];
    const [countResult] = await req.db.execute(countQuery, countParams);
    const total = countResult[0].total;

    res.json({
      logs,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get activity logs error:', error);
    res.status(500).json({ error: 'Failed to get activity logs' });
  }
});

// Create event and assign to user
router.post('/events/assign', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { user_id, title, description, event_date, event_time, location, is_surprise } = req.body;

    // Validate required fields
    if (!user_id || !title || !event_date) {
      return res.status(400).json({ error: 'User ID, title, and event date are required' });
    }

    // Check if user exists
    const [userCheck] = await req.db.execute('SELECT id FROM users WHERE id = ?', [user_id]);
    if (userCheck.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [result] = await req.db.execute(
      `INSERT INTO birthday_events 
       (user_id, title, description, event_date, event_time, location, is_surprise, assigned_by_admin)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE)`,
      [user_id, title, description, event_date, event_time, location, is_surprise || false]
    );

    await logActivity(req, 'EVENT_ASSIGN', `Event assigned to user ${user_id}: ${title}`);

    res.status(201).json({ 
      message: 'Event assigned successfully', 
      eventId: result.insertId 
    });
  } catch (error) {
    console.error('Assign event error:', error);
    res.status(500).json({ error: 'Failed to assign event' });
  }
});

// Get all events
router.get('/events', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const offset = (page - 1) * limit;

    const params = [parseInt(limit), parseInt(offset)];

    const [events] = await req.db.execute(
      'SELECT be.*, u.username, up.first_name, up.last_name ' +
      'FROM birthday_events be ' +
      'JOIN users u ON be.user_id = u.id ' +
      'LEFT JOIN user_profiles up ON be.user_id = up.user_id ' +
      'ORDER BY be.created_at DESC ' +
      'LIMIT ' + parseInt(limit) + ' OFFSET ' + parseInt(offset)
    );

    const [countResult] = await req.db.execute('SELECT COUNT(*) as total FROM birthday_events');
    const total = countResult[0].total;

    res.json({
      events,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get events error:', error);
    res.status(500).json({ error: 'Failed to get events' });
  }
});

// Get system health
router.get('/health', authenticateToken, requireAdmin, async (req, res) => {
  try {
    // Check database connection
    const [dbCheck] = await req.db.execute('SELECT 1 as test');
    
    // Get system info
    const memoryUsage = process.memoryUsage();
    const uptime = process.uptime();

    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      database: dbCheck.length > 0 ? 'connected' : 'disconnected',
      memory: {
        rss: Math.round(memoryUsage.rss / 1024 / 1024) + ' MB',
        heapUsed: Math.round(memoryUsage.heapUsed / 1024 / 1024) + ' MB',
        heapTotal: Math.round(memoryUsage.heapTotal / 1024 / 1024) + ' MB'
      },
      uptime: Math.round(uptime) + ' seconds',
      nodeVersion: process.version,
      platform: process.platform
    });
  } catch (error) {
    console.error('Health check error:', error);
    res.status(500).json({
      status: 'unhealthy',
      error: error.message
    });
  }
});

// Create scavenger hunt clue
router.post('/scavenger-hunts', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { event_id, title, clue, answer, location, order_index } = req.body;

    // Validate required fields
    if (!event_id || !title || !clue) {
      return res.status(400).json({ error: 'Event ID, title, and clue are required' });
    }

    // Check if event exists
    const [eventCheck] = await req.db.execute('SELECT id FROM birthday_events WHERE id = ?', [event_id]);
    if (eventCheck.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    const [result] = await req.db.execute(
      `INSERT INTO scavenger_hunt_items 
       (event_id, title, clue, answer, location, order_index, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [event_id, title, clue, answer, location, order_index, req.user.id]
    );

    await logActivity(req, 'SCAVENGER_HUNT_CREATE', `Scavenger hunt clue created: ${title}`);

    res.status(201).json({ 
      message: 'Scavenger hunt clue created successfully', 
      huntId: result.insertId 
    });
  } catch (error) {
    console.error('Create scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to create scavenger hunt clue' });
  }
});

// Update scavenger hunt clue
router.put('/scavenger-hunts/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, clue, answer, location, order_index, is_completed } = req.body;

    // Check if scavenger hunt exists
    const [huntCheck] = await req.db.execute('SELECT id FROM scavenger_hunt_items WHERE id = ?', [id]);
    if (huntCheck.length === 0) {
      return res.status(404).json({ error: 'Scavenger hunt clue not found' });
    }

    const [result] = await req.db.execute(
      `UPDATE scavenger_hunt_items 
       SET title = ?, clue = ?, answer = ?, location = ?, order_index = ?, is_completed = ?
       WHERE id = ?`,
      [title, clue, answer, location, order_index, is_completed, id]
    );

    await logActivity(req, 'SCAVENGER_HUNT_UPDATE', `Scavenger hunt clue updated: ${id}`);

    res.json({ message: 'Scavenger hunt clue updated successfully' });
  } catch (error) {
    console.error('Update scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to update scavenger hunt clue' });
  }
});

// Delete scavenger hunt clue
router.delete('/scavenger-hunts/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if scavenger hunt exists
    const [huntCheck] = await req.db.execute('SELECT id FROM scavenger_hunt_items WHERE id = ?', [id]);
    if (huntCheck.length === 0) {
      return res.status(404).json({ error: 'Scavenger hunt clue not found' });
    }

    await req.db.execute('DELETE FROM scavenger_hunt_items WHERE id = ?', [id]);

    await logActivity(req, 'SCAVENGER_HUNT_DELETE', `Scavenger hunt clue deleted: ${id}`);

    res.json({ message: 'Scavenger hunt clue deleted successfully' });
  } catch (error) {
    console.error('Delete scavenger hunt error:', error);
    res.status(500).json({ error: 'Failed to delete scavenger hunt clue' });
  }
});

// Update guest message
router.put('/guest-messages/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { is_public } = req.body;

    // Check if guest message exists
    const [messageCheck] = await req.db.execute('SELECT id FROM guest_messages WHERE id = ?', [id]);
    if (messageCheck.length === 0) {
      return res.status(404).json({ error: 'Guest message not found' });
    }

    await req.db.execute('UPDATE guest_messages SET is_public = ? WHERE id = ?', [is_public, id]);

    await logActivity(req, 'GUEST_MESSAGE_UPDATE', `Guest message ${is_public ? 'made public' : 'made private'}: ${id}`);

    res.json({ message: 'Guest message updated successfully' });
  } catch (error) {
    console.error('Update guest message error:', error);
    res.status(500).json({ error: 'Failed to update guest message' });
  }
});

// Delete guest message
router.delete('/guest-messages/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if guest message exists
    const [messageCheck] = await req.db.execute('SELECT id FROM guest_messages WHERE id = ?', [id]);
    if (messageCheck.length === 0) {
      return res.status(404).json({ error: 'Guest message not found' });
    }

    await req.db.execute('DELETE FROM guest_messages WHERE id = ?', [id]);

    await logActivity(req, 'GUEST_MESSAGE_DELETE', `Guest message deleted: ${id}`);

    res.json({ message: 'Guest message deleted successfully' });
  } catch (error) {
    console.error('Delete guest message error:', error);
    res.status(500).json({ error: 'Failed to delete guest message' });
  }
});

// Create and assign memory to user
router.post('/memories/assign', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { user_id, title, description, memory_date, is_public } = req.body;

    // Validate required fields
    if (!user_id || !title || !memory_date) {
      return res.status(400).json({ error: 'User ID, title, and memory date are required' });
    }

    // Check if user exists
    const [userCheck] = await req.db.execute('SELECT id FROM users WHERE id = ?', [user_id]);
    if (userCheck.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const [result] = await req.db.execute(
      `INSERT INTO memory_lane_items 
       (user_id, title, description, memory_date, is_public, assigned_by_admin)
       VALUES (?, ?, ?, ?, ?, TRUE)`,
      [user_id, title, description, memory_date, is_public || false]
    );

    await logActivity(req, 'MEMORY_ASSIGN', `Memory assigned to user ${user_id}: ${title}`);

    res.status(201).json({ 
      message: 'Memory assigned successfully', 
      memoryId: result.insertId 
    });
  } catch (error) {
    console.error('Assign memory error:', error);
    res.status(500).json({ error: 'Failed to assign memory' });
  }
});

// Delete memory
router.delete('/memories/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    // Check if memory exists
    const [memoryCheck] = await req.db.execute('SELECT id FROM memory_lane_items WHERE id = ?', [id]);
    if (memoryCheck.length === 0) {
      return res.status(404).json({ error: 'Memory not found' });
    }

    await req.db.execute('DELETE FROM memory_lane_items WHERE id = ?', [id]);

    await logActivity(req, 'MEMORY_DELETE', `Memory deleted: ${id}`);

    res.json({ message: 'Memory deleted successfully' });
  } catch (error) {
    console.error('Delete memory error:', error);
    res.status(500).json({ error: 'Failed to delete memory' });
  }
});

module.exports = router;
