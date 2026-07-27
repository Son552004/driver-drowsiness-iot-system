const mongoose = require('mongoose');

const healthDataSchema = new mongoose.Schema({
    bpm: { type: Number, required: true },       
    spo2: { type: Number, required: true },      
    isDrowsy: { type: Boolean, default: false }, 
    status: { type: String, default: "NORMAL" }, 
    timestamp: { type: Date, default: Date.now } 
});

module.exports = mongoose.model('HealthData', healthDataSchema);