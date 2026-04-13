const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// Authentication middleware
const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({ error: 'Access token required' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Check if session exists and is valid
    const [session] = await req.db.execute(
      'SELECT * FROM login_sessions WHERE session_token = ? AND expires_at > NOW()',
      [token]
    );

    if (session.length === 0) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    // Get user details
    const [users] = await req.db.execute(
      'SELECT id, username, email, role, is_active, locked_until FROM users WHERE id = ?',
      [decoded.userId]
    );

    if (users.length === 0) {
      return res.status(401).json({ error: 'User not found' });
    }

    const user = users[0];

    // Check if user is locked (skip for admin users)
    if (user.role !== 'admin' && user.locked_until && new Date(user.locked_until) > new Date()) {
      return res.status(423).json({ 
        error: 'Account locked', 
        lockedUntil: user.locked_until 
      });
    }

    // Check if user is active
    if (!user.is_active) {
      return res.status(403).json({ error: 'Account deactivated' });
    }

    req.user = user;
    next();
  } catch (error) {
    return res.status(403).json({ error: 'Invalid token' });
  }
};

// Role-based access control
const requireRole = (roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    next();
  };
};

// Admin only access
const requireAdmin = requireRole(['admin']);

// User only access
const requireUser = requireRole(['user', 'admin']);

// Generate JWT token
const generateToken = (userId) => {
  return jwt.sign(
    { userId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN }
  );
};

// Hash password
const hashPassword = async (password) => {
  const saltRounds = 12;
  return await bcrypt.hash(password, saltRounds);
};

// Compare password
const comparePassword = async (password, hash) => {
  return await bcrypt.compare(password, hash);
};

// Log activity
const logActivity = async (req, action, description) => {
  try {
    await req.db.execute(
      'INSERT INTO activity_logs (user_id, action, description, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)',
      [
        req.user ? req.user.id : null,
        action,
        description,
        req.ip,
        req.get('User-Agent')
      ]
    );
  } catch (error) {
    console.error('Activity log error:', error);
  }
};

module.exports = {
  authenticateToken,
  requireRole,
  requireAdmin,
  requireUser,
  generateToken,
  hashPassword,
  comparePassword,
  logActivity
};
