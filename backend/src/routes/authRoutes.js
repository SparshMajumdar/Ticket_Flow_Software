const express = require('express');
const bcrypt = require('bcryptjs');
const { signAuthToken, authenticateToken } = require('../middleware/auth');
const { sanitizeUser } = require('../repositories/store');

function createAuthRouter(store) {
  const router = express.Router();

  // POST /api/auth/register - Customer Registration
  router.post('/register', async (req, res, next) => {
    try {
      const { name, email, company, password } = req.body || {};

      if (!name || !email || !password) {
        return res.status(400).json({
          success: false,
          message: 'Name, email, and password are required.'
        });
      }

      if (String(password).length < 6) {
        return res.status(400).json({
          success: false,
          message: 'Password must be at least 6 characters long.'
        });
      }

      const existing = await store.findUserByEmail(email);
      if (existing) {
        return res.status(409).json({
          success: false,
          message: 'An account with this corporate email already exists.'
        });
      }

      const passwordHash = await bcrypt.hash(String(password), 8);
      const user = await store.createCustomer({ name, email, company, passwordHash });
      const token = signAuthToken(user);

      return res.status(201).json({
        success: true,
        user,
        token
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/login - Customer Password Login
  router.post('/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};

      if (!email || !password) {
        return res.status(400).json({
          success: false,
          message: 'Email and password are required.'
        });
      }

      const user = await store.findUserByEmail(email);
      if (!user || user.role !== 'customer') {
        return res.status(401).json({
          success: false,
          message: 'Account not found. Please verify your email or sign up.'
        });
      }

      const isMatch = await bcrypt.compare(String(password), user.passwordHash);
      if (!isMatch) {
        return res.status(401).json({
          success: false,
          message: 'Invalid password. Please check your credentials.'
        });
      }

      const safeUser = sanitizeUser(user);
      const token = signAuthToken(safeUser);

      return res.json({
        success: true,
        user: safeUser,
        token
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/magic-link - Customer Magic OTP / SSO Login
  router.post('/magic-link', async (req, res, next) => {
    try {
      const { email } = req.body || {};
      if (!email) {
        return res.status(400).json({
          success: false,
          message: 'Email is required for magic link authentication.'
        });
      }

      const normalized = String(email).trim().toLowerCase();
      let user = await store.findUserByEmail(normalized);

      if (!user) {
        const domain = normalized.split('@')[1] || 'company.com';
        const companyName = domain.split('.')[0].toUpperCase();
        const derivedName = normalized.split('@')[0].replace(/[._]/g, ' ');
        const passwordHash = await bcrypt.hash('password123', 8);
        user = await store.createCustomer({
          name: derivedName || 'Customer User',
          email: normalized,
          company: companyName,
          passwordHash
        });
      } else if (user.role !== 'customer') {
        return res.status(403).json({
          success: false,
          message: 'Staff accounts must sign in through the Staff Portal.'
        });
      } else {
        user = sanitizeUser(user);
      }

      const token = signAuthToken(user);
      return res.json({
        success: true,
        user,
        token
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/reset-password - Customer Password Reset
  router.post('/reset-password', async (req, res, next) => {
    try {
      const { email, newPassword } = req.body || {};
      if (!email || !newPassword || String(newPassword).length < 6) {
        return res.status(400).json({
          success: false,
          message: 'Valid email and a password of at least 6 characters are required.'
        });
      }

      const passwordHash = await bcrypt.hash(String(newPassword), 8);
      const updated = await store.updateUserPassword(email, passwordHash);

      if (!updated) {
        return res.status(404).json({
          success: false,
          message: 'No customer account found with that email address.'
        });
      }

      return res.json({
        success: true,
        message: 'Password reset successful! You can now log in with your new credentials.'
      });
    } catch (err) {
      return next(err);
    }
  });

  // POST /api/auth/staff/login - Organization Staff & Admin Login
  router.post('/staff/login', async (req, res, next) => {
    try {
      const { email, password, sso } = req.body || {};

      if (!email) {
        return res.status(400).json({
          success: false,
          message: 'Organization email is required.'
        });
      }

      const staffUser = await store.findUserByEmail(email);
      if (!staffUser || staffUser.role !== 'staff') {
        return res.status(401).json({
          success: false,
          message: 'Internal staff record not found for this email address.'
        });
      }

      if (!sso) {
        if (!password) {
          return res.status(400).json({
            success: false,
            message: 'Staff password is required.'
          });
        }
        const isMatch = await bcrypt.compare(String(password), staffUser.passwordHash);
        if (!isMatch) {
          return res.status(401).json({
            success: false,
            message: 'Invalid staff credentials.'
          });
        }
      }

      const safeUser = {
        ...sanitizeUser(staffUser),
        jobTitle: staffUser.jobTitle,
        roleTitle: staffUser.jobTitle
      };
      const token = signAuthToken(safeUser);

      return res.json({
        success: true,
        user: {
          id: safeUser.id,
          name: safeUser.name,
          email: safeUser.email,
          role: safeUser.jobTitle || 'Support Staff',
          accountType: 'staff',
          avatarText: safeUser.avatarText
        },
        token
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/auth/me - Current Authenticated User
  router.get('/me', authenticateToken, async (req, res, next) => {
    try {
      if (typeof store.findUserById === 'function') {
        const dbUser = await store.findUserById(req.user.id);
        if (!dbUser) {
          return res.status(401).json({
            success: false,
            message: 'Session expired or user no longer exists. Please sign in again.'
          });
        }
      }
      return res.json({
        success: true,
        user: req.user
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/auth/staff - List Staff Roster for Assignment Controls
  router.get('/staff', authenticateToken, async (req, res, next) => {
    try {
      const staff = await store.listStaff();
      return res.json({ success: true, staff });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = createAuthRouter;

