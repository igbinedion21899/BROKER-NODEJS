const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    role: {
      type: String,
      enum: ["user", "admin"],
      default: "user",
    },
    surname: {
      type: String,
      required: true,
      trim: true,
    },
    firstname: {
      type: String,
      required: true,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
      trim: true,
    },
    country: {
      type: String,
      required: true,
      trim: true,
    },
    account_type: {
      type: String,
      required: true,
      enum: ["Mini", "Standard", "Premium"],
    },
    currency: {
      type: String,
      required: true,
      enum: [
        "$ USD",
        "€ EUR",
        "£ GBP",
        "₹ INR",
        "¥ JPY",
        "A$ AUD",
        "C$ CAD",
        "CHF",
        "¥ CNY",
        "HK$ HKD",
        "S$ SGD",
      ],
    },
    deposit: {
      type: mongoose.Schema.Types.Decimal128,
      default: "0",
    },
    profit: {
      type: mongoose.Schema.Types.Decimal128,
      default: "0",
    },
    withdrawalCode: {
      type: String,
      trim: true,
    },
    taxFee: {
      type: Boolean,
      default: true,
    },
    miningFee: {
      type: Boolean,
      default: true,
    },
    leverage: {
      type: String,
      required: true,
      enum: ["1.1", "1.10", "1.50", "1.100"],
    },
    gender: {
      type: String,
      required: true,
      enum: ["Male", "Female", "Other"],
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
  },
  { timestamps: true }
);

userSchema.virtual("password").set(function (password) {
  this._password = password;
});

userSchema.pre("validate", async function () {
  if (this._password === undefined) {
    return;
  }

  if (typeof this._password !== "string" || this._password.length === 0) {
    this.invalidate("password", "Password is required.");
    return;
  }

  this.passwordHash = await bcrypt.hash(this._password, 12);
  this._password = undefined;
});

userSchema.methods.verifyPassword = function (password) {
  return bcrypt.compare(password, this.passwordHash);
};

module.exports = mongoose.model("User", userSchema);
