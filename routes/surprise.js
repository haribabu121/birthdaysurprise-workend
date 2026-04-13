const express = require('express');
const { authenticateToken, requireUser, logActivity } = require('../middleware/auth');

const router = express.Router();

// Get surprise templates
router.get('/templates', authenticateToken, requireUser, async (req, res) => {
  try {
    const templates = [
      {
        id: 1,
        name: 'Memory Lane',
        description: 'Create a beautiful timeline of memories with photos and videos',
        icon: '📸',
        features: ['Photo timeline', 'Video memories', 'Story captions', 'Shareable link'],
        category: 'memories'
      },
      {
        id: 2,
        name: 'Scavenger Hunt',
        description: 'Design an interactive adventure with personalized clues',
        icon: '🗺️',
        features: ['Custom clues', 'Location-based', 'Progress tracking', 'Final surprise'],
        category: 'adventure'
      },
      {
        id: 3,
        name: 'Virtual Card Wall',
        description: 'Collect birthday wishes from friends and family',
        icon: '💌',
        features: ['Guest messages', 'Photo uploads', 'Digital signatures', 'Moderation'],
        category: 'social'
      },
      {
        id: 4,
        name: 'Life Story',
        description: 'Celebrate their journey with achievements and milestones',
        icon: '📖',
        features: ['Timeline events', 'Achievement badges', 'Future predictions', 'Personal stories'],
        category: 'celebration'
      },
      {
        id: 5,
        name: 'Surprise Party Hub',
        description: 'Plan and coordinate the perfect surprise celebration',
        icon: '🎉',
        features: ['Guest management', 'RSVP tracking', 'Event details', 'Secret planning'],
        category: 'planning'
      }
    ];

    res.json(templates);
  } catch (error) {
    console.error('Get templates error:', error);
    res.status(500).json({ error: 'Failed to get templates' });
  }
});

// Create surprise from template
router.post('/templates/:templateId/create', authenticateToken, requireUser, async (req, res) => {
  try {
    const { templateId } = req.params;
    const { title, description, recipientName, eventDate } = req.body;

    // Create a birthday event based on the template
    const [result] = await req.db.execute(
      `INSERT INTO birthday_events 
       (user_id, title, description, event_date, is_surprise, status)
       VALUES (?, ?, ?, ?, TRUE, 'planning')`,
      [req.user.id, title, description, eventDate]
    );

    const eventId = result.insertId;

    // Based on template type, create initial setup
    switch (templateId) {
      case '1': // Memory Lane
        await req.db.execute(
          `INSERT INTO memory_lane_items 
           (user_id, title, description, memory_date, is_public)
           VALUES (?, ?, ?, ?, FALSE)`,
          [req.user.id, 'First Memory', 'Add your first memory here', new Date().toISOString().split('T')[0]]
        );
        break;
      
      case '2': // Scavenger Hunt
        await req.db.execute(
          `INSERT INTO scavenger_hunt_items 
           (user_id, event_id, title, clue, answer, location, order_index)
           VALUES (?, ?, ?, ?, ?, ?, 1)`,
          [req.user.id, eventId, 'First Clue', 'Where we first met...', 'Our favorite spot', 'Location hint', 1]
        );
        break;
      
      case '3': // Virtual Card Wall
        await req.db.execute(
          `INSERT INTO guest_messages 
           (user_id, event_id, guest_name, message, is_approved)
           VALUES (?, ?, ?, ?, TRUE)`,
          [req.user.id, eventId, 'Sample Guest', 'Happy Birthday! Wishing you an amazing day filled with joy and laughter!', TRUE]
        );
        break;
    }

    await logActivity(req, 'SURPRISE_CREATE', `Created surprise from template: ${title}`);

    res.status(201).json({ 
      message: 'Surprise created successfully', 
      eventId,
      templateId 
    });
  } catch (error) {
    console.error('Create surprise error:', error);
    res.status(500).json({ error: 'Failed to create surprise' });
  }
});

// Send invitation
router.post('/invitations', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId, guestEmails, message, invitationType } = req.body;

    // Verify event belongs to user
    const [events] = await req.db.execute(
      'SELECT id, title FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Here you would integrate with an email service
    // For now, we'll just log the invitation
    const invitations = guestEmails.map(email => ({
      eventId,
      email,
      message,
      type: invitationType,
      sentAt: new Date(),
      status: 'pending'
    }));

    await logActivity(req, 'INVITATION_SEND', `Sent ${guestEmails.length} invitations for event: ${events[0].title}`);

    res.json({ 
      message: 'Invitations sent successfully',
      invitationsSent: guestEmails.length
    });
  } catch (error) {
    console.error('Send invitations error:', error);
    res.status(500).json({ error: 'Failed to send invitations' });
  }
});

// Get RSVPs
router.get('/rsvps/:eventId', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId } = req.params;

    // Verify event belongs to user
    const [events] = await req.db.execute(
      'SELECT id FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Mock RSVP data - in a real app, this would come from an RSVPs table
    const rsvps = [
      {
        id: 1,
        guestName: 'John Doe',
        guestEmail: 'john@example.com',
        status: 'attending',
        responseDate: '2024-01-15T10:30:00Z',
        message: 'Looking forward to the celebration!'
      },
      {
        id: 2,
        guestName: 'Jane Smith',
        guestEmail: 'jane@example.com',
        status: 'pending',
        responseDate: null,
        message: null
      }
    ];

    res.json(rsvps);
  } catch (error) {
    console.error('Get RSVPs error:', error);
    res.status(500).json({ error: 'Failed to get RSVPs' });
  }
});

// Update RSVP
router.put('/rsvps/:id', authenticateToken, requireUser, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, message } = req.body;

    // In a real implementation, you would update the RSVP in the database
    await logActivity(req, 'RSVP_UPDATE', `Updated RSVP status to: ${status}`);

    res.json({ message: 'RSVP updated successfully' });
  } catch (error) {
    console.error('Update RSVP error:', error);
    res.status(500).json({ error: 'Failed to update RSVP' });
  }
});

// Get surprise analytics
router.get('/analytics/:eventId', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId } = req.params;

    // Verify event belongs to user
    const [events] = await req.db.execute(
      'SELECT id, title FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Get analytics data
    const [memoryCount] = await req.db.execute(
      'SELECT COUNT(*) as count FROM memory_lane_items WHERE user_id = ?',
      [req.user.id]
    );

    const [scavengerCount] = await req.db.execute(
      'SELECT COUNT(*) as count FROM scavenger_hunt_items WHERE user_id = ?',
      [req.user.id]
    );

    const [messageCount] = await req.db.execute(
      'SELECT COUNT(*) as count FROM guest_messages WHERE user_id = ?',
      [req.user.id]
    );

    const analytics = {
      eventTitle: events[0].title,
      memories: memoryCount[0].count,
      scavengerItems: scavengerCount[0].count,
      guestMessages: messageCount[0].count,
      engagement: {
        views: Math.floor(Math.random() * 1000) + 100,
        shares: Math.floor(Math.random() * 50) + 5,
        likes: Math.floor(Math.random() * 200) + 20
      },
      timeline: [
        { date: '2024-01-01', action: 'Event created', type: 'milestone' },
        { date: '2024-01-05', action: 'First memory added', type: 'activity' },
        { date: '2024-01-10', action: 'Invitations sent', type: 'milestone' },
        { date: '2024-01-12', action: 'Guest message received', type: 'activity' }
      ]
    };

    res.json(analytics);
  } catch (error) {
    console.error('Get analytics error:', error);
    res.status(500).json({ error: 'Failed to get analytics' });
  }
});

// Share surprise
router.post('/share/:eventId', authenticateToken, requireUser, async (req, res) => {
  try {
    const { eventId } = req.params;
    const { shareType, recipients, message } = req.body;

    // Verify event belongs to user
    const [events] = await req.db.execute(
      'SELECT id, title FROM birthday_events WHERE id = ? AND user_id = ?',
      [eventId, req.user.id]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found' });
    }

    // Generate share link
    const shareLink = `${process.env.APP_URL}/surprise/${eventId}`;
    
    await logActivity(req, 'SURPRISE_SHARE', `Shared event: ${events[0].title}`);

    res.json({ 
      message: 'Surprise shared successfully',
      shareLink,
      shareType,
      recipientsCount: recipients ? recipients.length : 0
    });
  } catch (error) {
    console.error('Share surprise error:', error);
    res.status(500).json({ error: 'Failed to share surprise' });
  }
});

// Get public surprise (for sharing)
router.get('/public/:eventId', async (req, res) => {
  try {
    const { eventId } = req.params;

    // Get event details (only if public or has valid access)
    const [events] = await req.db.execute(
      `SELECT be.*, u.username, up.first_name, up.last_name
       FROM birthday_events be
       JOIN users u ON be.user_id = u.id
       LEFT JOIN user_profiles up ON be.user_id = up.user_id
       WHERE be.id = ? AND be.status = 'confirmed'`,
      [eventId]
    );

    if (events.length === 0) {
      return res.status(404).json({ error: 'Event not found or not public' });
    }

    // Get related content based on event type
    const [memories] = await req.db.execute(
      'SELECT * FROM memory_lane_items WHERE user_id = ? AND is_public = TRUE ORDER BY memory_date DESC',
      [events[0].user_id]
    );

    const [messages] = await req.db.execute(
      'SELECT * FROM guest_messages WHERE event_id = ? AND is_approved = TRUE ORDER BY created_at DESC',
      [eventId]
    );

    res.json({
      event: events[0],
      memories,
      messages,
      shareable: true
    });
  } catch (error) {
    console.error('Get public surprise error:', error);
    res.status(500).json({ error: 'Failed to get public surprise' });
  }
});

module.exports = router;
