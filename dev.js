// Local testing only. On Vercel, api/index.js is used directly.
const express = require('express');
const path = require('path');
const app = require('./api/index');
app.use(express.static(path.join(__dirname, 'public')));
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`PaperVault running at http://localhost:${port}`));
