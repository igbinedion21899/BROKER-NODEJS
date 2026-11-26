const mongoose = require("mongoose");

const depositSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    methodKey: {
      type: String,
      required: true,
      enum: ["bitcoin", "ethereum", "cashapp", "zelle", "paypal"],
    },
    methodName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 50,
    },
    amount: {
      type: mongoose.Schema.Types.Decimal128,
      required: true,
    },
    currency: {
      type: String,
      required: true,
      trim: true,
    },
    receiptData: {
      type: Buffer,
      required: true,
      select: false,
    },
    receiptMimeType: {
      type: String,
      required: true,
      enum: ["image/jpeg", "image/png", "image/webp"],
    },
    status: {
      type: String,
      enum: ["pending", "accepted", "rejected"],
      default: "pending",
      required: true,
    },
    reviewedAt: Date,
    reviewedBy: String,
  },
  { timestamps: true }
);

depositSchema.index({ userId: 1, createdAt: -1 });
depositSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("Deposit", depositSchema);
