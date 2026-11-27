const encodingSettings = {
  audioBitrate: process.env.AUDIO_BITRATE || "128000", // 128kbps
  maxAudioChannels: process.env.MAX_AUDIO_CHANNELS || "2", // stereo

  // caution changing these values
  container: "mp4", // Default container format
  videoCodec: "h264", // Default video codec
  audioCodec: "aac", // Default audio codec
  // Subtitle defaults
  SubtitleMethod: "Encode",
  SubtitleCodec: "srt"
};

module.exports.encodingSettings = encodingSettings;
