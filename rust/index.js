"use strict";

const path = require("node:path");

const addonPath = path.join(__dirname, "iishko-performance.node");
const nativeModule = { exports: {} };
process.dlopen(nativeModule, addonPath);

module.exports = nativeModule.exports;
