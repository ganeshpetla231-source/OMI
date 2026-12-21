const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const env = require("../config/env");
const User = require("../models/User");
const ApiError = require("../utils/ApiError");

const MOBILE_CLIENTS = new Set(["android"]);

function createToken(user, client) {
  return jwt.sign(
    { sub: user.id || user._id.toString(), tv: user.tokenVersion },
    env.jwtSecret,
    { expiresIn: MOBILE_CLIENTS.has(client) ? env.mobileJwtExpiresIn : env.jwtExpiresIn }
  );
}

async function register({ name, email, password, client }) {
  const existing = await User.findOne({ email: email.toLowerCase().trim() });
  if (existing) {
    throw new ApiError(409, "Email already registered");
  }

  const passwordHash = await bcrypt.hash(password, 11);
  const user = await User.create({
    name: name.trim(),
    email: email.toLowerCase().trim(),
    passwordHash,
    role: "student"
  });

  return { user: user.toJSON(), token: createToken(user, client) };
}

async function login({ email, password, client }) {
  const normalizedEmail = email.toLowerCase().trim();
  const user = await User.findOne({ email: normalizedEmail }).select("+passwordHash");
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
    throw new ApiError(401, "Invalid email or password");
  }
  return { user: user.toJSON(), token: createToken(user, client) };
}

async function logout(user) {
  user.tokenVersion += 1;
  await user.save();
  return null;
}

async function changePassword(userId, { currentPassword, newPassword, client }) {
  const user = await User.findById(userId).select("+passwordHash");
  if (!user) {
    throw new ApiError(401, "Session expired, please log in again");
  }
  if (!(await bcrypt.compare(currentPassword, user.passwordHash))) {
    throw new ApiError(400, "Current password is incorrect");
  }

  user.passwordHash = await bcrypt.hash(newPassword, 11);
  user.tokenVersion += 1;
  await user.save();

  return { token: createToken(user, client) };
}

module.exports = { register, login, logout, changePassword, createToken };
