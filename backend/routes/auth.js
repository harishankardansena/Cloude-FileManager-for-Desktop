const express = require('express');
const { google } = require('googleapis');
const mongoose = require('mongoose');
const User = require('../models/User');
const router = express.Router();

// ─── In-memory user fallback ──────────────────────────────────────────────────
const memUsers = {};

function isMongoReady() {
  return mongoose.connection.readyState === 1;
}

// ─── OAuth Polling State ──────────────────────────────────────────────────────
const pendingLogins = {}; // loginId -> { status, userId, reason }

// ─── OAuth2 Client Factory ────────────────────────────────────────────────────
function getOAuth2Client() {
  const redirectUri = process.env.RENDER_EXTERNAL_URL 
    ? `${process.env.RENDER_EXTERNAL_URL}/auth/callback`
    : process.env.BACKEND_URL 
      ? `${process.env.BACKEND_URL}/auth/callback`
      : 'http://localhost:5000/auth/callback';

  return new google.auth.OAuth2(
    process.env.GOOGLE_WEB_CLIENT_ID,
    process.env.GOOGLE_WEB_CLIENT_SECRET,
    redirectUri
  );
}

const SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
];

// ─── GET /auth/google — Redirect to Google ───────────────────────────────────
router.get('/google', (req, res) => {
  const { loginId } = req.query;
  const oauth2Client = getOAuth2Client();
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
    state: loginId || '', // pass loginId in state
  });
  res.redirect(url);
});

// ─── GET /auth/callback — Handle OAuth Code Exchange ─────────────────────────
router.get('/callback', async (req, res) => {
  const { code, error, state } = req.query; // state is loginId
  const FRONTEND_URL = process.env.FRONTEND_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:5173';

  if (error) {
    if (state) pendingLogins[state] = { status: 'error', reason: error };
    return res.send("<h1 style='font-family: sans-serif; text-align: center; margin-top: 50px;'>Sign-in failed. You can safely close this tab and return to the app.</h1><script>setTimeout(window.close, 3000)</script>");
  }

  try {
    const oauth2Client = getOAuth2Client();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    // Get user info
    const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
    const { data: profile } = await oauth2.userinfo.get();

    // Upsert user — MongoDB or memory
    let user;
    if (isMongoReady()) {
      user = await User.findOne({ googleId: profile.id });
      if (!user) {
        user = new User({ googleId: profile.id, email: profile.email, name: profile.name, avatar: profile.picture });
      }
      user.googleTokens = tokens;
      user.lastLogin = new Date();
      await user.save();
      req.session.userId = user._id.toString();
    } else {
      // In-memory user store
      const existingId = Object.keys(memUsers).find(k => memUsers[k].googleId === profile.id);
      const userId = existingId || `mem_${Date.now()}`;
      memUsers[userId] = { _id: userId, googleId: profile.id, email: profile.email, name: profile.name, avatar: profile.picture, googleTokens: tokens };
      req.session.userId = userId;
      req.session.userTokens = tokens;
    }

    req.session.save(() => {
      if (state) pendingLogins[state] = { status: 'success', userId: req.session.userId };
      res.send("<h1 style='font-family: sans-serif; text-align: center; margin-top: 50px;'>Login Successful! You can safely close this tab and return to the app.</h1><script>setTimeout(window.close, 3000)</script>");
    });
  } catch (err) {
    console.error('OAuth callback error:', err);
    if (state) pendingLogins[state] = { status: 'error', reason: 'token_exchange_failed' };
    res.send("<h1 style='font-family: sans-serif; text-align: center; margin-top: 50px;'>Sign-in failed. You can safely close this tab and return to the app.</h1><script>setTimeout(window.close, 3000)</script>");
  }
});

// ─── GET /auth/status — Polling Endpoint for Desktop App ─────────────────────
router.get('/status', (req, res) => {
  const { loginId } = req.query;
  if (!loginId) return res.status(400).json({ error: 'Missing loginId' });
  
  const login = pendingLogins[loginId];
  if (!login) return res.json({ status: 'pending' });

  if (login.status === 'success') {
    // Authenticate the polling client
    req.session.userId = login.userId;
    req.session.save(() => {
      delete pendingLogins[loginId];
      res.json({ status: 'success' });
    });
  } else if (login.status === 'error') {
    delete pendingLogins[loginId];
    res.json({ status: 'error', reason: login.reason });
  } else {
    res.json({ status: 'pending' });
  }
});

// ─── GET /auth/me — Get Current User ─────────────────────────────────────────
router.get('/me', async (req, res) => {
  if (!req.session.userId) {
    return res.status(401).json({ authenticated: false, user: null });
  }
  try {
    if (isMongoReady()) {
      const user = await User.findById(req.session.userId).select('-googleTokens');
      if (!user) return res.status(401).json({ authenticated: false, user: null });
      return res.json({ authenticated: true, user });
    }
    // Memory fallback
    const user = memUsers[req.session.userId];
    if (!user) return res.status(401).json({ authenticated: false, user: null });
    const { googleTokens, ...safeUser } = user;
    res.json({ authenticated: true, user: safeUser });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── POST /auth/logout — Sign Out ────────────────────────────────────────────
router.post('/logout', (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: 'Logout failed' });
    res.clearCookie('connect.sid');
    res.json({ success: true });
  });
});

module.exports = router;
