const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { AppError } = require('../middleware/errorHandler');

const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'Name is required').max(200),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1, 'Password is required').max(128),
});

function signToken(user, jwtSecret) {
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      name: user.name,
    },
    jwtSecret,
    { expiresIn: '24h' }
  );
}

function createAuthRouter(pool, config) {
  const router = express.Router();

  router.post('/auth/signup', async (req, res, next) => {
    try {
      const { email, password, name } = signupSchema.parse(req.body);
      const passwordHash = await bcrypt.hash(password, config.bcryptRounds);

      let result;
      try {
        result = await pool.query(
          `INSERT INTO users (email, password_hash, name)
           VALUES ($1, $2, $3)
           RETURNING id, email, name, created_at`,
          [email, passwordHash, name]
        );
      } catch (err) {
        if (err && err.code === '23505') {
          throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
        }
        throw err;
      }

      const user = result.rows[0];
      const token = signToken(user, config.jwtSecret);
      return res.status(201).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const { email, password } = loginSchema.parse(req.body);

      const result = await pool.query(
        `SELECT id, email, name, password_hash, created_at
         FROM users
         WHERE email = $1`,
        [email]
      );

      if (result.rows.length === 0) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const row = result.rows[0];
      const valid = await bcrypt.compare(password, row.password_hash);
      if (!valid) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const user = {
        id: row.id,
        email: row.email,
        name: row.name,
        created_at: row.created_at,
      };
      const token = signToken(user, config.jwtSecret);
      return res.status(200).json({ token, user });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

module.exports = { createAuthRouter };
