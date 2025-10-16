import express from "express";
import dotenv from "dotenv";
import fs from "fs";
import http from 'http';
import path, { dirname } from "path";
import { fileURLToPath } from "url";
import admin from "firebase-admin";
import { Server } from 'socket.io';
import pool from "./db.js";
import routes from "./routes.js";
import calls from "./calls.js";
import noti from "./noti.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000;

app.use(express.json());
app.use("/api", routes);
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.IO
const io = new Server(server, {
  cors: { origin: '*' } // allow cross-origin requests
});

// Track online users: { userId: socketId }
let onlineUsers = {};

io.on('connection', (socket) => {
  console.log('⚡ User connected:', socket.id);

  // User joins chat
  socket.on('joinRoom', ({ senderId, receiverId }) => {
    onlineUsers[senderId] = socket.id;
    const room = [senderId, receiverId].sort().join('_');
    socket.join(room);
    console.log(`User ${senderId} joined room: ${room}`);
  });

  // Handle sending messages
  socket.on('sendMessage', async ({ senderId, receiverId, chatText }) => {
    if (!senderId || !receiverId || !chatText) return;

    try {
      // Save message to DB
      const sql = 'INSERT INTO chats (sender_id, receiver_id, chat_text) VALUES (?, ?, ?)';
      await pool.execute(sql, [senderId, receiverId, chatText]);
    } catch (err) {
      console.error('DB error:', err);
    }

    // Emit message to receiver if online
    const room = [senderId, receiverId].sort().join('_');
    io.to(room).emit('receiveMessage', {
      senderId,
      receiverId,
      chatText,
      timestamp: new Date(),
    });
  });

  // Disconnect
  socket.on('disconnect', () => {
    console.log('⚠️ User disconnected:', socket.id);
    // Remove from onlineUsers
    for (const [userId, id] of Object.entries(onlineUsers)) {
      if (id === socket.id) {
        delete onlineUsers[userId];
        console.log(`User ${userId} removed from online users`);
      }
    }
  });
});

// Connect to MySQL and start server
(async () => {
  try {
    const connection = await pool.getConnection();
    console.log("✅ MySQL connected");
    connection.release();

    server.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  } catch (err) {
    console.error("❌ DB connection error:", err.message);
    process.exit(1);
  }
})();
