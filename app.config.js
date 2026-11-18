// Expo reads app.json first and passes it here as `config`.
// Push notifications on Android need Firebase: once google-services.json (from the
// Firebase console, for package com.anonymous.Mobile) is placed next to this file, it is
// added to the build automatically. Without it the app still builds, but Android phones
// can't receive push notifications (e.g. "New training session") while the app is closed.
/* global __dirname */
const fs = require('fs');
const path = require('path');

module.exports = ({ config }) => {
  const googleServices = path.join(__dirname, 'google-services.json');
  if (fs.existsSync(googleServices)) {
    config.android = { ...config.android, googleServicesFile: './google-services.json' };
  } else {
    console.warn(
      '[app.config] google-services.json not found: Android push notifications are disabled in this build.'
    );
  }
  return config;
};
