const express = require('express');
const Joi = require('joi');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const { v4: uuidv4 } = require('uuid');
const nodemailer = require('nodemailer');
const jwt = require('jsonwebtoken');
const {
  generateToken,
  hashPassword,
  comparePassword,
  logActivity,
  authenticateToken
} = require('../middleware/auth');

const router = express.Router();

// Validation schemas
const registerSchema = Joi.object({
  username: Joi.string().min(3).max(50).pattern(/^[a-zA-Z0-9_]+$/).required(),
  email: Joi.string().email().required(),
  password: Joi.string().min(8).pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/).required(),
  confirmPassword: Joi.string().valid(Joi.ref('password')).required().messages({
    'any.only': 'Passwords do not match',
    'any.required': 'Confirm password is required'
  }),
  firstName: Joi.string().min(1).max(50).required(),
  lastName: Joi.string().min(1).max(50).optional(),
  terms: Joi.boolean().valid(true).required().messages({
    'any.only': 'You must accept the terms and conditions',
    'any.required': 'You must accept the terms and conditions'
  })
});

const loginSchema = Joi.object({
  email: Joi.string().email().required(),
  password: Joi.string().required(),
  twoFactorCode: Joi.string().optional()
});

const forgotPasswordSchema = Joi.object({
  email: Joi.string().email().required()
});

const resetPasswordSchema = Joi.object({
  token: Joi.string().required(),
  password: Joi.string().min(8).required()
});

// Email transporter
const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: process.env.EMAIL_PORT,
  secure: false,
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  }
});

// Register endpoint
router.post('/register', async (req, res) => {
  try {
    const { error, value } = registerSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const { username, email, password, firstName, lastName } = value;

    // Check if user already exists
    const [existingUsers] = await req.db.execute(
      'SELECT id FROM users WHERE email = ? OR username = ?',
      [email, username]
    );

    if (existingUsers.length > 0) {
      return res.status(409).json({ error: 'User already exists' });
    }

    // Hash password
    const passwordHash = await hashPassword(password);

    // Create user
    const [result] = await req.db.execute(
      'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
      [username, email, passwordHash]
    );

    const userId = result.insertId;

    // Create user profile
    await req.db.execute(
      'INSERT INTO user_profiles (user_id, first_name, last_name) VALUES (?, ?, ?)',
      [userId, firstName || null, lastName || null]
    );

    // Generate email verification token
    const verificationToken = uuidv4();
    await req.db.execute(
      'INSERT INTO email_verification_tokens (user_id, token, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 24 HOUR))',
      [userId, verificationToken]
    );

    // Send verification email (optional - don't fail registration if email fails)
    try {
      const verificationUrl = `${process.env.APP_URL}/verify-email?token=${verificationToken}`;
      await transporter.sendMail({
        from: process.env.EMAIL_USER,
        to: email,
        subject: 'Verify your email - Birthday Surprise',
        html: `
          <h2>Welcome to Birthday Surprise!</h2>
          <p>Please click the link below to verify your email address:</p>
          <a href="${verificationUrl}" style="background: #007bff; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">Verify Email</a>
          <p>This link will expire in 24 hours.</p>
        `
      });
    } catch (emailError) {
      console.log('Email sending failed, but registration succeeded:', emailError.message);
      // Continue with registration even if email fails
    }

    await logActivity(req, 'USER_REGISTER', `User registered: ${email}`);

    res.status(201).json({
      message: 'User registered successfully. Please check your email to verify your account.',
      userId
    });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// Login endpoint
router.post('/login', async (req, res) => {
  try {
    console.log('Login attempt for email:', req.body.email);
    
    const { error, value } = loginSchema.validate(req.body);
    if (error) {
      console.log('Validation error:', error.details[0].message);
      return res.status(400).json({ error: error.details[0].message });
    }

    const { email, password, twoFactorCode } = value;

    // Get user
    console.log('Fetching user from database...');
    const [users] = await req.db.execute(
      'SELECT * FROM users WHERE email = ?',
      [email]
    );

    if (users.length === 0) {
      console.log('User not found:', email);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const user = users[0];
    console.log('User found:', user.id, user.email, user.role);

    // Check if account is locked (skip for admin users)
    if (user.role !== 'admin' && user.locked_until && new Date(user.locked_until) > new Date()) {
      console.log('Account locked:', email);
      return res.status(423).json({
        error: 'Account locked due to too many failed attempts',
        lockedUntil: user.locked_until
      });
    }

    // Check if account is active
    if (!user.is_active) {
      console.log('Account deactivated:', email);
      return res.status(403).json({ error: 'Account deactivated' });
    }

    // Verify password
    console.log('Verifying password...');
    const isValidPassword = await comparePassword(password, user.password_hash);
    
    if (!isValidPassword) {
      console.log('Invalid password for:', email);
      // Increment failed attempts (skip for admin users)
      if (user.role !== 'admin') {
        const failedAttempts = user.failed_login_attempts + 1;
        const maxAttempts = 5;
        
        if (failedAttempts >= maxAttempts) {
          // Lock account for 30 minutes
          await req.db.execute(
            'UPDATE users SET failed_login_attempts = ?, locked_until = DATE_ADD(NOW(), INTERVAL 30 MINUTE) WHERE id = ?',
            [failedAttempts, user.id]
          );
          
          await logActivity(req, 'ACCOUNT_LOCKED', `Account locked: ${email}`);
          return res.status(423).json({ error: 'Account locked due to too many failed attempts' });
        } else {
          await req.db.execute(
            'UPDATE users SET failed_login_attempts = ? WHERE id = ?',
            [failedAttempts, user.id]
          );
        }
      }
      
      await logActivity(req, 'LOGIN_FAILED', `Failed login attempt: ${email}`);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    console.log('Password verified successfully for:', email);

    // Check 2FA if enabled
    if (user.two_factor_enabled) {
      console.log('2FA enabled for user:', email);
      if (!twoFactorCode) {
        return res.status(200).json({
          requiresTwoFactor: true,
          message: 'Two-factor authentication code required'
        });
      }

      const verified = speakeasy.totp.verify({
        secret: user.two_factor_secret,
        encoding: 'base32',
        token: twoFactorCode,
        window: 2
      });

      if (!verified) {
        await logActivity(req, 'LOGIN_FAILED_2FA', `Failed 2FA attempt: ${email}`);
        return res.status(401).json({ error: 'Invalid two-factor code' });
      }
    }

    // Reset failed attempts (skip for admin users since they don't get locked)
    if (user.role !== 'admin') {
      await req.db.execute(
        'UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
        [user.id]
      );
    }

    // Generate token and create session
    console.log('Generating token...');
    const token = generateToken(user.id);
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    console.log('Creating session...');
    await req.db.execute(
      'INSERT INTO login_sessions (user_id, session_token, ip_address, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)',
      [user.id, token, req.ip, req.get('User-Agent'), expiresAt]
    );

    // Get user profile
    console.log('Fetching user profile...');
    const [profiles] = await req.db.execute(
      'SELECT * FROM user_profiles WHERE user_id = ?',
      [user.id]
    );

    await logActivity(req, 'LOGIN_SUCCESS', `User logged in: ${email}`);

    console.log('Login successful for:', email);
    res.json({
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        isVerified: user.is_verified,
        profile: profiles[0] || null
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// Logout endpoint
router.post('/logout', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token) {
      await req.db.execute(
        'DELETE FROM login_sessions WHERE session_token = ?',
        [token]
      );
    }

    await logActivity(req, 'LOGOUT', 'User logged out');
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ error: 'Logout failed' });
  }
});

// Forgot password endpoint
router.post('/forgot-password', async (req, res) => {
  try {
    const { error, value } = forgotPasswordSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const { email } = value;

    const [users] = await req.db.execute(
      'SELECT id FROM users WHERE email = ?',
      [email]
    );

    if (users.length === 0) {
      // Don't reveal if email exists or not
      return res.json({ message: 'If an account exists, a password reset link has been sent' });
    }

    const user = users[0];
    const resetToken = uuidv4();

    // Delete any existing reset tokens for this user
    await req.db.execute(
      'DELETE FROM password_reset_tokens WHERE user_id = ?',
      [user.id]
    );

    // Create new reset token
    await req.db.execute(
      'INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
      [user.id, resetToken]
    );

    // Send reset email
    const resetUrl = `${process.env.APP_URL}/reset-password?token=${resetToken}`;
    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: email,
      subject: 'Reset your password - Birthday Surprise',
      html: `
        <h2>Password Reset Request</h2>
        <p>Click the link below to reset your password:</p>
        <a href="${resetUrl}" style="background: #dc3545; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">Reset Password</a>
        <p>This link will expire in 1 hour.</p>
        <p>If you didn't request this, please ignore this email.</p>
      `
    });

    await logActivity(req, 'PASSWORD_RESET_REQUEST', `Password reset requested: ${email}`);

    res.json({ message: 'If an account exists, a password reset link has been sent' });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Failed to process password reset' });
  }
});

// Reset password endpoint
router.post('/reset-password', async (req, res) => {
  try {
    const { error, value } = resetPasswordSchema.validate(req.body);
    if (error) {
      return res.status(400).json({ error: error.details[0].message });
    }

    const { token, password } = value;

    // Get reset token
    const [tokens] = await req.db.execute(
      'SELECT * FROM password_reset_tokens WHERE token = ? AND expires_at > NOW() AND used = FALSE',
      [token]
    );

    if (tokens.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired reset token' });
    }

    const resetToken = tokens[0];

    // Hash new password
    const passwordHash = await hashPassword(password);

    // Update password
    await req.db.execute(
      'UPDATE users SET password_hash = ?, failed_login_attempts = 0, locked_until = NULL WHERE id = ?',
      [passwordHash, resetToken.user_id]
    );

    // Mark token as used
    await req.db.execute(
      'UPDATE password_reset_tokens SET used = TRUE WHERE id = ?',
      [resetToken.id]
    );

    // Invalidate all sessions for this user
    await req.db.execute(
      'DELETE FROM login_sessions WHERE user_id = ?',
      [resetToken.user_id]
    );

    await logActivity(req, 'PASSWORD_RESET_SUCCESS', `Password reset completed for user ID: ${resetToken.user_id}`);

    res.json({ message: 'Password reset successfully. Please login with your new password.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Failed to reset password' });
  }
});

// Verify token endpoint
router.get('/verify', authenticateToken, async (req, res) => {
  try {
    // Get user profile to return with token verification
    const [profiles] = await req.db.execute(
      `SELECT u.id, u.username, u.email, u.role, u.is_verified, u.two_factor_enabled,
        up.first_name, up.last_name, up.phone, up.bio, up.profile_image, up.birth_date
       FROM users u
       LEFT JOIN user_profiles up ON u.id = up.user_id
       WHERE u.id = ?`,
      [req.user.id]
    );

    const user = {
      id: req.user.id,
      username: req.user.username,
      email: req.user.email,
      role: req.user.role,
      isVerified: req.user.is_verified,
      profile: profiles[0] || null
    };

    res.json({ user });
  } catch (error) {
    console.error('Token verification error:', error);
    res.status(500).json({ error: 'Token verification failed' });
  }
});

// Verify email endpoint
router.get('/verify-email', async (req, res) => {
  try {
    const { token } = req.query;

    if (!token) {
      return res.status(400).json({ error: 'Verification token required' });
    }

    const [tokens] = await req.db.execute(
      'SELECT * FROM email_verification_tokens WHERE token = ? AND expires_at > NOW() AND used = FALSE',
      [token]
    );

    if (tokens.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired verification token' });
    }

    const verificationToken = tokens[0];

    // Mark user as verified
    await req.db.execute(
      'UPDATE users SET is_verified = TRUE WHERE id = ?',
      [verificationToken.user_id]
    );

    // Mark token as used
    await req.db.execute(
      'UPDATE email_verification_tokens SET used = TRUE WHERE id = ?',
      [verificationToken.id]
    );

    await logActivity(req, 'EMAIL_VERIFIED', `Email verified for user ID: ${verificationToken.user_id}`);

    res.json({ message: 'Email verified successfully' });
  } catch (error) {
    console.error('Email verification error:', error);
    res.status(500).json({ error: 'Failed to verify email' });
  }
});

// Generate 2FA secret
router.post('/2fa/generate', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ error: 'Access token required' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const [users] = await req.db.execute(
      'SELECT * FROM users WHERE id = ?',
      [decoded.userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = users[0];
    const secret = speakeasy.generateSecret({
      name: `Birthday Surprise (${user.email})`,
      issuer: 'Birthday Surprise'
    });

    // Save secret to user (but don't enable yet)
    await req.db.execute(
      'UPDATE users SET two_factor_secret = ? WHERE id = ?',
      [secret.base32, user.id]
    );

    const qrCodeUrl = await QRCode.toDataURL(secret.otpauth_url);

    res.json({
      secret: secret.base32,
      qrCode: qrCodeUrl,
      message: 'Scan the QR code with your authenticator app and verify to enable 2FA'
    });
  } catch (error) {
    console.error('2FA generation error:', error);
    res.status(500).json({ error: 'Failed to generate 2FA secret' });
  }
});

// Enable 2FA
router.post('/2fa/enable', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ error: 'Access token required' });
    }

    const { verificationCode } = req.body;

    if (!verificationCode) {
      return res.status(400).json({ error: 'Verification code required' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const [users] = await req.db.execute(
      'SELECT * FROM users WHERE id = ?',
      [decoded.userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = users[0];

    if (!user.two_factor_secret) {
      return res.status(400).json({ error: '2FA secret not generated' });
    }

    const verified = speakeasy.totp.verify({
      secret: user.two_factor_secret,
      encoding: 'base32',
      token: verificationCode,
      window: 2
    });

    if (!verified) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    // Enable 2FA
    await req.db.execute(
      'UPDATE users SET two_factor_enabled = TRUE WHERE id = ?',
      [user.id]
    );

    await logActivity(req, '2FA_ENABLED', `2FA enabled for user ID: ${user.id}`);

    res.json({ message: 'Two-factor authentication enabled successfully' });
  } catch (error) {
    console.error('2FA enable error:', error);
    res.status(500).json({ error: 'Failed to enable 2FA' });
  }
});

// Disable 2FA
router.post('/2fa/disable', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ error: 'Access token required' });
    }

    const { password, verificationCode } = req.body;

    if (!password || !verificationCode) {
      return res.status(400).json({ error: 'Password and verification code required' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    const [users] = await req.db.execute(
      'SELECT * FROM users WHERE id = ?',
      [decoded.userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = users[0];

    // Verify password
    const isValidPassword = await comparePassword(password, user.password_hash);
    if (!isValidPassword) {
      return res.status(401).json({ error: 'Invalid password' });
    }

    // Verify 2FA code
    const verified = speakeasy.totp.verify({
      secret: user.two_factor_secret,
      encoding: 'base32',
      token: verificationCode,
      window: 2
    });

    if (!verified) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    // Disable 2FA
    await req.db.execute(
      'UPDATE users SET two_factor_enabled = FALSE, two_factor_secret = NULL WHERE id = ?',
      [user.id]
    );

    await logActivity(req, '2FA_DISABLED', `2FA disabled for user ID: ${user.id}`);

    res.json({ message: 'Two-factor authentication disabled successfully' });
  } catch (error) {
    console.error('2FA disable error:', error);
    res.status(500).json({ error: 'Failed to disable 2FA' });
  }
});

module.exports = router;
