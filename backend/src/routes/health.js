const express = require('express');

function createHealthRouter(pool) {
  const router = express.Router();

  router.get('/health', async (req, res) => {
    try {
      const result = await pool.query('SELECT clock_timestamp() AS server_time');
      return res.status(200).json({
        status: 'ok',
        db: 'up',
        server_time: result.rows[0].server_time,
      });
    } catch {
      return res.status(503).json({
        status: 'error',
        db: 'down',
      });
    }
  });

  return router;
}

module.exports = { createHealthRouter };
