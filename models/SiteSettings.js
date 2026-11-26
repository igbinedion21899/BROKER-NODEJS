const mongoose = require("mongoose");

const depositMethodSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      enum: ["bitcoin", "ethereum", "cashapp", "zelle", "paypal"],
      immutable: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 50,
    },
    detailLabel: {
      type: String,
      required: true,
      trim: true,
      maxlength: 30,
    },
    detailValue: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
    },
    enabled: {
      type: Boolean,
      default: true,
    },
  },
  { _id: false }
);

const siteSettingsSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: "global",
    },
    siteName: {
      type: String,
      default: "Krest",
      trim: true,
      maxlength: 80,
    },
    logoData: {
      type: Buffer,
      select: false,
    },
    logoMimeType: {
      type: String,
      enum: ["", "image/jpeg", "image/png", "image/webp"],
      default: "",
    },
    livechatScript: {
      type: String,
      default: "",
      maxlength: 3000,
    },
    depositMethods: {
      type: [depositMethodSchema],
      default: () => [
        {
          key: "bitcoin",
          name: "Bitcoin",
          detailLabel: "address",
          detailValue: "bc1q4n4d6jntha8j7hxvy7hxyzexmxk029grw5jm7h",
          enabled: true,
        },
        {
          key: "ethereum",
          name: "Ethereum",
          detailLabel: "address",
          detailValue: "0x743Bf82a4c2d72b1F5E583aFce2C58426e5ae714",
          enabled: true,
        },
        {
          key: "cashapp",
          name: "Cashapp",
          detailLabel: "cashtag",
          detailValue: "$KrestOfficialPay",
          enabled: true,
        },
        {
          key: "zelle",
          name: "Zelle",
          detailLabel: "email",
          detailValue: "payments@krestfinance.com",
          enabled: true,
        },
        {
          key: "paypal",
          name: "Paypal",
          detailLabel: "email",
          detailValue: "billing@krestfinance.com",
          enabled: true,
        },
      ],
    },
  },
  { timestamps: true }
);

siteSettingsSchema.statics.getSingleton = async function () {
  const existing = await this.findById("global");
  if (existing) {
    return existing;
  }

  try {
    return await this.create({ _id: "global" });
  } catch (error) {
    if (error.code !== 11000) {
      throw error;
    }

    const createdByAnotherRequest = await this.findById("global");
    if (!createdByAnotherRequest) {
      throw error;
    }
    return createdByAnotherRequest;
  }
};

module.exports = mongoose.model("SiteSettings", siteSettingsSchema);
