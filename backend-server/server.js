const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const http = require('http');
const { Server } = require('socket.io');
const mqtt = require('mqtt');

try {
  require('dotenv').config();
} catch (_) {}

// ============================================================
// 1. APP / SERVER / SOCKET.IO
// ============================================================

const app = express();

const ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:8081',
  'http://localhost:5173',
  process.env.APP_URL || 'https://your-app-domain.com',
  process.env.WEB_DASHBOARD_URL || 'https://your-dashboard-domain.com',
];

const corsOptions = {
  origin(origin, callback) {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error('❌ CORS không được phép từ origin này'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
};

const server = http.createServer(app);

const io = new Server(server, {
  cors: corsOptions,
  transports: ['websocket', 'polling'],
});

app.use(express.json({ limit: '2mb' }));
app.use(cors(corsOptions));

// ============================================================
// 2. CONFIG
// ============================================================

const PORT = process.env.PORT || 3000;

const requiredEnvironmentVariables = [
  'MONGO_URI',
  'JWT_SECRET',
  'MQTT_HOST',
  'MQTT_USER',
  'MQTT_PASS',
];
const missingEnvironmentVariables = requiredEnvironmentVariables.filter(
  (name) => !process.env[name],
);

if (missingEnvironmentVariables.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvironmentVariables.join(', ')}`,
  );
}

const MONGO_URI = process.env.MONGO_URI;

const JWT_SECRET = process.env.JWT_SECRET;

const MQTT_HOST = process.env.MQTT_HOST;

const MQTT_PORT = Number(process.env.MQTT_PORT || 8883);

const MQTT_USER = process.env.MQTT_USER;

const MQTT_PASS = process.env.MQTT_PASS;

const MQTT_UPLOAD_TOPIC = 'HealthData_Upload_2026';
const MQTT_UPLOAD_OLD_TOPIC = 'DoAnIoT_HealthData_Upload_2026';
const MQTT_COMMAND_TOPIC = 'HealthData_Command_2026';
const MQTT_ACK_TOPIC = 'HealthData_Ack_2026';

const MQTT_UPLOAD_TOPICS = [
  MQTT_UPLOAD_TOPIC,
  MQTT_UPLOAD_OLD_TOPIC,
];

const VALID_DEVICE_COMMANDS = [
  'SLEEP',
  'WAKEUP',
  'RESTART',
  'ALERT_ON',
  'ALERT_OFF',
];

// AI filter
const DROWSY_CONFIRM_COUNT = 3;
const AWAKE_CONFIRM_COUNT = 3;
const AI_CONFIDENCE_THRESHOLD = 0.75;

// Command control
const COMMAND_TIMEOUT = 30000;
const MIN_COMMAND_INTERVAL = 3000;

// Buffer DB
const BATCH_SIZE = 60;
const BATCH_INTERVAL = 60000;

// ============================================================
// 3. MONGODB
// ============================================================

mongoose
  .connect(MONGO_URI)
  .then(() => {
    console.log(' ĐÃ KẾT NỐI MONGODB ATLAS THÀNH CÔNG!');
  })
  .catch((err) => {
    console.error(' LỖI KẾT NỐI MONGODB:', err.message);
  });

const userSchema = new mongoose.Schema({
  username: {
    type: String,
    required: true,
    unique: true,
    trim: true,
  },
  password: {
    type: String,
    required: true,
  },
  fullName: {
    type: String,
    required: true,
    trim: true,
  },
});

const User = mongoose.model('User', userSchema);

const healthSchema = new mongoose.Schema({
  userId: {
    type: String,
    required: true,
    index: true,
  },
  bpm: {
    type: Number,
    default: 0,
  },
  spo2: {
    type: Number,
    default: 0,
  },
  isDrowsy: {
    type: Boolean,
    default: false,
  },
  confirmedDrowsy: {
    type: Boolean,
    default: false,
  },
  aiConfidence: {
    type: Number,
    default: 0,
  },
  alertLevel: {
    type: String,
    default: 'NORMAL',
  },
  message: {
    type: String,
    default: 'Trạng thái bình thường',
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
});

healthSchema.index({ timestamp: 1 }, { expireAfterSeconds: 30 * 24 * 60 * 60 });

const HealthData = mongoose.model('HealthData', healthSchema);

// ============================================================
// 4. GLOBAL STATE
// ============================================================

const latestUserState = {};
const aiAlertState = {};
const deviceAlertState = {};
const pendingCommands = new Map();
const dataBuffer = {};

// ============================================================
// 5. AUTH MIDDLEWARE
// ============================================================

function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization || '';

  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      error: '❌ Thiếu token! Vui lòng đăng nhập.',
    });
  }

  const token = authHeader.split(' ')[1];

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      error: '❌ Token không hợp lệ hoặc đã hết hạn.',
    });
  }
}

// ============================================================
// 6. DATA BUFFER
// ============================================================

async function flushDataBuffer(userId) {
  try {
    if (!userId) return;
    if (!dataBuffer[userId] || dataBuffer[userId].length === 0) return;

    const batch = [...dataBuffer[userId]];
    dataBuffer[userId] = [];

    await HealthData.insertMany(batch);

    console.log(` Đã ghi ${batch.length} bản ghi vào MongoDB cho user ${userId}`);
  } catch (error) {
    console.error(' Lỗi flushDataBuffer:', error.message);
  }
}

function addToBuffer(payload) {
  const {
    userId,
    bpm,
    spo2,
    isDrowsy = false,
    confirmedDrowsy = false,
    aiConfidence = 0,
    alertLevel = 'NORMAL',
    message = 'Trạng thái bình thường',
  } = payload;

  if (!userId) return;

  if (!dataBuffer[userId]) {
    dataBuffer[userId] = [];
  }

  dataBuffer[userId].push({
    userId,
    bpm,
    spo2,
    isDrowsy,
    confirmedDrowsy,
    aiConfidence,
    alertLevel,
    message,
    timestamp: new Date(),
  });

  if (dataBuffer[userId].length >= BATCH_SIZE) {
    flushDataBuffer(userId);
  }
}

setInterval(() => {
  Object.keys(dataBuffer).forEach((userId) => {
    flushDataBuffer(userId);
  });
}, BATCH_INTERVAL);

// ============================================================
// 7. MQTT
// ============================================================

const mqttOptions = {
  host: MQTT_HOST,
  port: MQTT_PORT,
  protocol: 'mqtts',
  username: MQTT_USER,
  password: MQTT_PASS,
  reconnectPeriod: 3000,
  connectTimeout: 30000,
};

const mqttClient = mqtt.connect(mqttOptions);

mqttClient.on('connect', () => {
  console.log(' Đã kết nối HiveMQ Cloud bảo mật!');

  mqttClient.subscribe(MQTT_UPLOAD_TOPICS, { qos: 1 }, (err) => {
    if (err) {
      console.error(' Lỗi subscribe MQTT upload topics:', err.message);
    } else {
      console.log(` Đã subscribe dữ liệu: ${MQTT_UPLOAD_TOPICS.join(', ')}`);
    }
  });

  mqttClient.subscribe(MQTT_ACK_TOPIC, { qos: 1 }, (err) => {
    if (err) {
      console.error(' Lỗi subscribe ACK:', err.message);
    } else {
      console.log(` Đã subscribe: ${MQTT_ACK_TOPIC}`);
    }
  });
});

mqttClient.on('reconnect', () => {
  console.log(' MQTT đang reconnect...');
});

mqttClient.on('error', (err) => {
  console.error(' MQTT error:', err.message);
});

// ============================================================
// 8. DEVICE COMMAND HELPER
// ============================================================

function publishDeviceCommand(userId, command, source = 'SERVER') {
  if (!mqttClient || !mqttClient.connected) {
    console.log(' MQTT chưa kết nối, không gửi được lệnh:', command);
    return false;
  }

  if (!VALID_DEVICE_COMMANDS.includes(command)) {
    console.log(' Lệnh không hợp lệ:', command);
    return false;
  }

  const commandId = `cmd_${userId}_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  const payload = {
    commandId,
    userId,
    command,
    source,
    timestamp: new Date().toISOString(),
  };

  mqttClient.publish(
    MQTT_COMMAND_TOPIC,
    JSON.stringify(payload),
    { qos: 1 },
    (err) => {
      if (err) {
        console.error(' Lỗi gửi MQTT command:', err.message);
      } else {
        console.log(' Đã gửi command MQTT:', payload);
      }
    },
  );

  return true;
}

function setDeviceAlert(userId, shouldAlert, source = 'SERVER_ANALYSIS') {
  const now = Date.now();

  if (!deviceAlertState[userId]) {
    deviceAlertState[userId] = {
      isAlertOn: false,
      lastCommandTime: 0,
    };
  }

  const state = deviceAlertState[userId];

  if (now - state.lastCommandTime < MIN_COMMAND_INTERVAL) {
    return;
  }

  if (shouldAlert && !state.isAlertOn) {
    state.isAlertOn = true;
    state.lastCommandTime = now;

    console.log(' Gửi ALERT_ON xuống ESP32:', userId);
    publishDeviceCommand(userId, 'ALERT_ON', source);
    return;
  }

  if (!shouldAlert && state.isAlertOn) {
    state.isAlertOn = false;
    state.lastCommandTime = now;

    console.log(' Gửi ALERT_OFF xuống ESP32:', userId);
    publishDeviceCommand(userId, 'ALERT_OFF', source);
  }
}

// ============================================================
// 9. ANALYSIS LOGIC
// ============================================================

function analyzeUserStatus({ bpm, spo2, confirmedDrowsy }) {
  let level = 'NORMAL';
  let shouldAlert = false;
  const reasons = [];

  const safeBpm = typeof bpm === 'number' ? bpm : Number(bpm);
  const safeSpo2 = typeof spo2 === 'number' ? spo2 : Number(spo2);

  if (!Number.isNaN(safeSpo2) && safeSpo2 > 0) {
    if (safeSpo2 < 90) {
      level = 'DANGER';
      shouldAlert = true;
      reasons.push('SpO2 rất thấp');
    } else if (safeSpo2 < 95) {
      if (level !== 'DANGER') level = 'WARNING';
      reasons.push('SpO2 hơi thấp');
    }
  }

  if (!Number.isNaN(safeBpm) && safeBpm > 0) {
    if (safeBpm < 50) {
      level = 'DANGER';
      shouldAlert = true;
      reasons.push('Nhịp tim quá thấp');
    } else if (safeBpm > 120) {
      level = 'DANGER';
      shouldAlert = true;
      reasons.push('Nhịp tim quá cao');
    } else if (safeBpm < 60 || safeBpm > 100) {
      if (level !== 'DANGER') level = 'WARNING';
      reasons.push('Nhịp tim ngoài vùng bình thường');
    }
  }

  if (confirmedDrowsy === true) {
    level = 'DANGER';
    shouldAlert = true;
    reasons.push('AI xác nhận buồn ngủ liên tiếp');
  }

  return {
    level,
    shouldAlert,
    reasons,
    message:
      reasons.length > 0
        ? reasons.join(', ')
        : 'Trạng thái bình thường',
  };
}

function processAIResult(userId, isDrowsy, confidence = 1.0) {
  if (!aiAlertState[userId]) {
    aiAlertState[userId] = {
      drowsyCount: 0,
      awakeCount: 0,
      confirmedDrowsy: false,
    };
  }

  const state = aiAlertState[userId];

  const validDrowsy =
    isDrowsy === true && confidence >= AI_CONFIDENCE_THRESHOLD;

  if (validDrowsy) {
    state.drowsyCount += 1;
    state.awakeCount = 0;
  } else if (isDrowsy === false) {
    state.awakeCount += 1;
    state.drowsyCount = 0;
  }

  if (state.drowsyCount >= DROWSY_CONFIRM_COUNT) {
    state.confirmedDrowsy = true;
  }

  if (state.awakeCount >= AWAKE_CONFIRM_COUNT) {
    state.confirmedDrowsy = false;
  }

  if (!latestUserState[userId]) {
    latestUserState[userId] = {};
  }

  latestUserState[userId].rawIsDrowsy = isDrowsy;
  latestUserState[userId].confirmedDrowsy = state.confirmedDrowsy;
  latestUserState[userId].aiConfidence = confidence;
  latestUserState[userId].lastAIUpdate = new Date();

  console.log(' AI state:', {
    userId,
    isDrowsy,
    confidence,
    drowsyCount: state.drowsyCount,
    awakeCount: state.awakeCount,
    confirmedDrowsy: state.confirmedDrowsy,
  });

  return state;
}

function emitAnalysisUpdate(userId) {
  const state = latestUserState[userId] || {};
  const tServerEmitMs = Date.now();

  const analysis = analyzeUserStatus({
    bpm: state.bpm,
    spo2: state.spo2,
    confirmedDrowsy: !!state.confirmedDrowsy,
  });

  const payload = {
    userId,
    bpm: state.bpm || 0,
    spo2: state.spo2 || 0,

    // raw AI result
    isDrowsy: !!state.rawIsDrowsy,
    aiConfidence: state.aiConfidence || 0,

    // confirmed AI result after filter
    confirmedDrowsy: !!state.confirmedDrowsy,

    alertLevel: analysis.level,
    shouldAlert: analysis.shouldAlert,
    reasons: analysis.reasons,
    message: analysis.message,

    timestamp: new Date(),
    latency: state.latencyTrace
      ? {
          ...state.latencyTrace,
          tServerEmitMs,
        }
      : undefined,
  };

  io.timeout(5000)
    .to(`user_${userId}`)
    .emit('analysis_update', payload, (err, responses = []) => {
      if (payload.latency?.traceId) {
        console.log('[LATENCY][SOCKET_ACK]', {
          traceId: payload.latency.traceId,
          socketAckRoundTripMs: Date.now() - tServerEmitMs,
          appAckCount: err ? 0 : responses.length,
        });
      }
    });

  setDeviceAlert(userId, analysis.shouldAlert, 'SERVER_ANALYSIS');

  return payload;
}

// ============================================================
// 10. AUTH ROUTES
// ============================================================

app.post('/api/register', async (req, res) => {
  try {
    const { username, password, fullName } = req.body;

    if (!username || !password || !fullName) {
      return res.status(400).json({
        success: false,
        error: 'Thiếu username, password hoặc fullName.',
      });
    }

    const existingUser = await User.findOne({ username });

    if (existingUser) {
      return res.status(400).json({
        success: false,
        error: 'Tên đăng nhập đã tồn tại.',
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await User.create({
      username,
      password: hashedPassword,
      fullName,
    });

    return res.status(201).json({
      success: true,
      message: 'Đăng ký thành công.',
      userId: user._id.toString(),
    });
  } catch (error) {
    console.error(' Register error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi server khi đăng ký.',
    });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({
        success: false,
        error: 'Thiếu username hoặc password.',
      });
    }

    const user = await User.findOne({ username });

    if (!user) {
      return res.status(401).json({
        success: false,
        error: 'Sai tài khoản hoặc mật khẩu.',
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        success: false,
        error: 'Sai tài khoản hoặc mật khẩu.',
      });
    }

    const token = jwt.sign(
      {
        userId: user._id.toString(),
      },
      JWT_SECRET,
      {
        expiresIn: '30d',
      },
    );

    return res.status(200).json({
      success: true,
      message: 'Đăng nhập thành công.',
      token,
      userId: user._id.toString(),
      fullName: user.fullName,
      username: user.username,
    });
  } catch (error) {
    console.error(' Login error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi server khi đăng nhập.',
    });
  }
});

// ============================================================
// 11. HEALTH DATA HTTP ROUTE
// ============================================================

app.post('/api/data', async (req, res) => {
  try {
    const { userId, bpm, spo2 } = req.body;

    if (!userId) {
      return res.status(400).json({
        success: false,
        error: 'Thiếu userId.',
      });
    }

    const safeBpm = Number(bpm) || 0;
    const safeSpo2 = Math.min(100, Math.max(0, Number(spo2) || 0));

    if (!latestUserState[userId]) {
      latestUserState[userId] = {};
    }

    latestUserState[userId].bpm = safeBpm;
    latestUserState[userId].spo2 = safeSpo2;
    latestUserState[userId].lastHealthUpdate = new Date();

    const analysisPayload = emitAnalysisUpdate(userId);

    addToBuffer({
      userId,
      bpm: safeBpm,
      spo2: safeSpo2,
      isDrowsy: !!latestUserState[userId].rawIsDrowsy,
      confirmedDrowsy: !!latestUserState[userId].confirmedDrowsy,
      aiConfidence: latestUserState[userId].aiConfidence || 0,
      alertLevel: analysisPayload.alertLevel,
      message: analysisPayload.message,
    });

    io.to(`user_${userId}`).emit('health_update', {
      userId,
      heartRate: safeBpm,
      bpm: safeBpm,
      spo2: safeSpo2,
      timestamp: new Date(),
    });

    return res.status(200).json({
      success: true,
      message: 'Đã nhận dữ liệu sức khỏe.',
      analysis: analysisPayload,
    });
  } catch (error) {
    console.error(' /api/data error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi server khi nhận dữ liệu.',
    });
  }
});

// ============================================================
// 12. AI DROWSINESS ROUTE
// ============================================================

app.post('/api/ai/drowsiness-alert', verifyToken, (req, res) => {
  try {
    const userId = req.userId;
    const { isDrowsy, confidence } = req.body;

    if (typeof isDrowsy !== 'boolean') {
      return res.status(400).json({
        success: false,
        error: 'Thiếu hoặc sai kiểu isDrowsy. isDrowsy phải là boolean.',
      });
    }

    const aiConfidence =
      typeof confidence === 'number'
        ? Math.max(0, Math.min(confidence, 1))
        : 1.0;

    const aiState = processAIResult(userId, isDrowsy, aiConfidence);

    const drowsinessPayload = {
      userId,
      isDrowsy,
      confidence: aiConfidence,
      drowsyCount: aiState.drowsyCount,
      awakeCount: aiState.awakeCount,
      confirmedDrowsy: aiState.confirmedDrowsy,
      timestamp: new Date(),
    };

    io.to(`user_${userId}`).emit('drowsiness_update', drowsinessPayload);

    const analysisPayload = emitAnalysisUpdate(userId);

    return res.status(200).json({
      success: true,
      message: 'Server đã nhận kết quả AI.',
      ai: drowsinessPayload,
      analysis: analysisPayload,
    });
  } catch (error) {
    console.error(' /api/ai/drowsiness-alert error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi server khi xử lý kết quả AI.',
    });
  }
});

// ============================================================
// 13. HISTORY ROUTES
// ============================================================

app.get('/api/data/:userId', verifyToken, async (req, res) => {
  try {
    const { userId } = req.params;

    if (req.userId !== userId) {
      return res.status(403).json({
        success: false,
        error: '❌ Không được phép lấy dữ liệu của user khác.',
      });
    }

    await flushDataBuffer(userId);

    const data = await HealthData.find({ userId })
      .sort({ timestamp: -1 })
      .limit(100);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    console.error(' /api/data/:userId error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi lấy dữ liệu.',
    });
  }
});

app.get('/api/history/:userId', verifyToken, async (req, res) => {
  try {
    const { userId } = req.params;

    if (req.userId !== userId) {
      return res.status(403).json({
        success: false,
        error: '❌ Không được phép lấy lịch sử của user khác.',
      });
    }

    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const skip = (page - 1) * limit;

    if (page === 1) {
      await flushDataBuffer(userId);
    }

    const total = await HealthData.countDocuments({ userId });

    const history = await HealthData.find({ userId })
      .sort({ timestamp: -1 })
      .skip(skip)
      .limit(limit);

    return res.status(200).json({
      success: true,
      data: history,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: skip + limit < total,
      },
    });
  } catch (error) {
    console.error(' /api/history/:userId error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi lấy lịch sử.',
    });
  }
});

app.delete('/api/history/delete-range', verifyToken, async (req, res) => {
  try {
    const { userId, startDate, endDate } = req.body;

    if (req.userId !== userId) {
      return res.status(403).json({
        success: false,
        error: '❌ Không được phép xóa dữ liệu của user khác.',
      });
    }

    if (!userId || !startDate || !endDate) {
      return res.status(400).json({
        success: false,
        error: 'Thiếu userId, startDate hoặc endDate.',
      });
    }

    await flushDataBuffer(userId);

    const result = await HealthData.deleteMany({
      userId,
      timestamp: {
        $gte: new Date(startDate),
        $lte: new Date(endDate),
      },
    });

    return res.status(200).json({
      success: true,
      message: `Đã xóa ${result.deletedCount} bản ghi.`,
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    console.error(' delete-range error:', error.message);

    return res.status(500).json({
      success: false,
      error: 'Lỗi xóa dữ liệu.',
    });
  }
});

// ============================================================
// 14. DEVICE CONTROL ROUTE: APP -> SERVER -> ESP32 -> ACK
// ============================================================

app.post('/api/device/control', verifyToken, async (req, res) => {
  const userId = req.userId;
  const { command } = req.body;

  if (!command) {
    return res.status(400).json({
      success: false,
      error: 'Thiếu command.',
    });
  }

  if (!VALID_DEVICE_COMMANDS.includes(command)) {
    return res.status(400).json({
      success: false,
      error: 'Lệnh không hợp lệ.',
      validCommands: VALID_DEVICE_COMMANDS,
    });
  }

  if (!mqttClient || !mqttClient.connected) {
    return res.status(503).json({
      success: false,
      error: 'MQTT chưa kết nối, không thể gửi lệnh xuống ESP32.',
    });
  }

  const commandId = `cmd_${userId}_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  const payload = {
    commandId,
    userId,
    command,
    source: 'MOBILE_APP',
    timestamp: new Date().toISOString(),
  };

  console.log(' App yêu cầu gửi lệnh xuống ESP32:', payload);

  const commandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingCommands.delete(commandId);

      reject(
        new Error(
          'ESP32 không phản hồi ACK trong thời gian cho phép.',
        ),
      );
    }, COMMAND_TIMEOUT);

    pendingCommands.set(commandId, {
      userId,
      command,
      timeout,
      resolve,
      reject,
    });
  });

  mqttClient.publish(
    MQTT_COMMAND_TOPIC,
    JSON.stringify(payload),
    { qos: 1 },
    (err) => {
      if (err) {
        const pending = pendingCommands.get(commandId);

        if (pending) {
          clearTimeout(pending.timeout);
          pendingCommands.delete(commandId);
          pending.reject(err);
        }

        console.error(' Lỗi publish MQTT command:', err.message);
      } else {
        console.log(` Đã publish command MQTT: ${command}`);
      }
    },
  );

  try {
    const ack = await commandPromise;

    return res.status(200).json({
      success: true,
      message: `ESP32 đã xác nhận lệnh ${command}.`,
      commandId,
      ack,
    });
  } catch (error) {
    console.error(' Timeout hoặc lỗi chờ ACK:', error.message);

    return res.status(504).json({
      success: false,
      error: 'Đã gửi lệnh nhưng ESP32 không phản hồi ACK.',
      commandId,
    });
  }
});

// ============================================================
// 15. MQTT MESSAGE HANDLER
// ============================================================

mqttClient.on('message', async (topic, message) => {
  const raw = message.toString();

  console.log(`\n [MQTT] Topic: ${topic}`);
  console.log(` [MQTT] Payload: ${raw}`);

  // ACK từ ESP32
  if (topic === MQTT_ACK_TOPIC) {
    try {
      const ackData = JSON.parse(raw);

      const { commandId, userId, command, status } = ackData;

      console.log(' Nhận ACK từ ESP32:', ackData);

      if (!commandId) {
        console.log(' ACK thiếu commandId.');
        return;
      }

      const pending = pendingCommands.get(commandId);

      if (!pending) {
        console.log(' ACK không khớp command đang chờ:', commandId);
        return;
      }

      if (String(pending.userId) !== String(userId)) {
        console.log(' ACK sai userId:', {
          pendingUserId: pending.userId,
          ackUserId: userId,
        });
        return;
      }

      clearTimeout(pending.timeout);
      pendingCommands.delete(commandId);

      pending.resolve({
        commandId,
        userId,
        command,
        status,
        timestamp: new Date().toISOString(),
      });

      return;
    } catch (error) {
      console.error(' Lỗi parse ACK:', error.message);
      return;
    }
  }

  // Dữ liệu sức khỏe từ ESP32
  if (MQTT_UPLOAD_TOPICS.includes(topic)) {
    const tServerReceiveMs = Date.now();

    try {
      const data = JSON.parse(raw);

      const { userId, bpm, spo2, traceId, tSensorMs, tQueueMs, tMqttMs } = data;

      if (!userId) {
        console.log(' MQTT upload thiếu userId.');
        return;
      }

      const safeBpm = Number(bpm) || 0;
      const safeSpo2 = Math.min(100, Math.max(0, Number(spo2) || 0));

      if (!latestUserState[userId]) {
        latestUserState[userId] = {};
      }

      latestUserState[userId].bpm = safeBpm;
      latestUserState[userId].spo2 = safeSpo2;
      latestUserState[userId].lastHealthUpdate = new Date();
      latestUserState[userId].latencyTrace = {
        traceId,
        tSensorMs,
        tQueueMs,
        tMqttMs,
        tServerReceiveMs,
      };

      const analysisPayload = emitAnalysisUpdate(userId);

      addToBuffer({
        userId,
        bpm: safeBpm,
        spo2: safeSpo2,
        isDrowsy: !!latestUserState[userId].rawIsDrowsy,
        confirmedDrowsy: !!latestUserState[userId].confirmedDrowsy,
        aiConfidence: latestUserState[userId].aiConfidence || 0,
        alertLevel: analysisPayload.alertLevel,
        message: analysisPayload.message,
      });

      io.to(`user_${userId}`).emit('health_update', {
        userId,
        heartRate: safeBpm,
        bpm: safeBpm,
        spo2: safeSpo2,
        timestamp: new Date(),
        latency: analysisPayload.latency,
      });

      if (analysisPayload.latency?.traceId) {
        console.log('[LATENCY][SERVER]', {
          traceId: analysisPayload.latency.traceId,
          serverProcessMs:
            analysisPayload.latency.tServerEmitMs -
            analysisPayload.latency.tServerReceiveMs,
        });
      }

      console.log(' Đã xử lý dữ liệu sức khỏe:', {
        userId,
        bpm: safeBpm,
        spo2: safeSpo2,
        alertLevel: analysisPayload.alertLevel,
        shouldAlert: analysisPayload.shouldAlert,
      });

      return;
    } catch (error) {
      console.error(' Lỗi xử lý MQTT upload:', error.message);
    }
  }
});

// ============================================================
// 16. SOCKET.IO
// ============================================================

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;

  if (!token) {
    return next(new Error('❌ Thiếu token Socket.io.'));
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    socket.userId = decoded.userId;
    next();
  } catch (error) {
    return next(new Error('❌ Token Socket.io không hợp lệ.'));
  }
});

io.on('connection', (socket) => {
  console.log(` Người dùng ${socket.userId} vừa kết nối Socket.io`);

  socket.join(`user_${socket.userId}`);

  console.log(` Auto-join room user_${socket.userId}`);

  socket.on('join_user_room', () => {
    socket.join(`user_${socket.userId}`);
    console.log(` User ${socket.userId} joined room user_${socket.userId}`);
  });

  socket.on('disconnect', () => {
    console.log(` Người dùng ${socket.userId} đã ngắt kết nối.`);
  });
});

// ============================================================
// 17. BASIC ROUTE
// ============================================================

app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'Health IoT Server is running.',
    mqttConnected: !!mqttClient.connected,
    time: new Date(),
  });
});

// ============================================================
// 18. START SERVER
// ============================================================

server.listen(PORT, () => {
  console.log(` Server và Socket.io đang chạy tại cổng ${PORT}`);
});
