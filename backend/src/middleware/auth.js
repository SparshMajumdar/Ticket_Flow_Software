const jwt = require('jsonwebtoken');
const config = require('../config/env');

function signAuthToken(user) {
  const payload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    company: user.company || null,
    jobTitle: user.jobTitle || null,
    avatarText: user.avatarText
  };
  return jwt.sign(payload, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const [scheme, token] = authHeader.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required. Missing or invalid Bearer token.'
    });
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      name: decoded.name,
      role: decoded.role,
      company: decoded.company,
      jobTitle: decoded.jobTitle,
      avatarText: decoded.avatarText
    };
    return next();
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: 'Session expired or invalid token. Please sign in again.'
    });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Insufficient permissions for this operation.'
      });
    }
    return next();
  };
}

module.exports = {
  signAuthToken,
  authenticateToken,
  requireRole
};

