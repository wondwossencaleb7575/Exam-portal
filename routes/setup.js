'use strict';
// One-time setup routes (lib/setup.js). Public status; creating the owner needs SETUP_TOKEN; claiming needs a signed-in administrator too.
const express = require('express');
const A = require('../lib/auth');
const { wrap } = require('../lib/http');
const SETUP = require('../lib/setup');
const r = express.Router();
r.get('/status', wrap(async (req, res) => res.json(await SETUP.status())));
r.post('/owner', wrap(async (req, res) => res.json(await SETUP.createOwner(req.body || {}, req.ip))));
r.post('/claim', A.requireAuth({ roles: ['admin'] }), wrap(async (req, res) => res.json(await SETUP.claimOwner(req.user, req.body?.token, req.ip))));
module.exports = r;
