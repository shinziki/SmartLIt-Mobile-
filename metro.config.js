// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// The on-phone face matching model (assets/models/mobilefacenet.tflite) ships as an asset
config.resolver.assetExts.push('tflite');

module.exports = config;
