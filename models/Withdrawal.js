const mongoose = require("mongoose");

const destinationDetailsSchema = new mongoose.Schema(
  {
    walletAddress: { type: String, trim: true, maxlength: 300 },
    bankName: { type: String, trim: true, maxlength: 100 },
    accountName: { type: String, trim: true, maxlength: 100 },
    accountNumber: { type: String, trim: true, maxlength: 100 },
    routingNumber: { type: String, trim: true, maxlength: 100 },
    paypalEmail: { type: String, trim: true, maxlength: 254 },
    cashtag: { type: String, trim: true, maxlength: 100 },
  },
  { _id: false }
);

const withdrawalSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    method: {
      type: String,
      required: true,
      enum: ["Bitcoin", "Ethereum", "Bank Transfer", "Paypal", "Cashapp"],
    },
    destinationDetails: {
      type: destinationDetailsSchema,
      required: true,
      select: false,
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

withdrawalSchema.index({ userId: 1, createdAt: -1 });
withdrawalSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model("Withdrawal", withdrawalSchema);
