require("dotenv").config();

const crypto = require("crypto");
const express = require("express");
const mongoose = require("mongoose");
const morgan = require("morgan");
const multer = require("multer");
const path = require("path");
const session = require("express-session");
const { MongoStore } = require("connect-mongo");
const Deposit = require("./models/Deposit");
const SiteSettings = require("./models/SiteSettings");
const User = require("./models/User");
const Verification = require("./models/Verification");
const Withdrawal = require("./models/Withdrawal");
const { convertToBtc } = require("./services/bitcoin");

const app = express();
const port = process.env.PORT || 3000;
const uploadReceiptFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 2, fieldSize: 10 * 1024 },
}).single("receipt");
const uploadSiteLogo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 30, fieldSize: 10 * 1024 },
}).single("siteLogo");
const uploadVerificationDocuments = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 2, fields: 1, fieldSize: 1024 },
}).fields([
  { name: "front_page", maxCount: 1 },
  { name: "back_page", maxCount: 1 },
]);

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

app.use(express.urlencoded({ extended: false, limit: "10kb" }));
app.use(morgan("dev"));

function createAuthenticatedSession(req, res, next, sessionKey, sessionValue, redirectPath) {
  const otherSessionKey = sessionKey === "userId" ? "adminEmail" : "userId";
  const otherSessionValue = req.session[otherSessionKey];

  req.session.regenerate((error) => {
    if (error) {
      return next(error);
    }

    if (otherSessionValue) {
      req.session[otherSessionKey] = otherSessionValue;
    }
    req.session[sessionKey] = sessionValue;
    req.session.save((saveError) => {
      if (saveError) {
        return next(saveError);
      }

      res.redirect(redirectPath);
    });
  });
}

function endAuthenticatedSession(req, res, next, sessionKey, redirectPath) {
  delete req.session[sessionKey];
  if (req.session.userId || req.session.adminEmail) {
    return req.session.save((error) => {
      if (error) {
        return next(error);
      }
      return res.redirect(redirectPath);
    });
  }

  return endSession(req, res, next, redirectPath);
}

function endSession(req, res, next, redirectPath) {
  req.session.destroy((error) => {
    if (error) {
      return next(error);
    }

    res.clearCookie("connect.sid");
    res.redirect(redirectPath);
  });
}

function requireRole(role, loginPath) {
  return async (req, res, next) => {
    if (!req.session.userId) {
      return res.redirect(loginPath);
    }

    try {
      const user = await User.findById(req.session.userId);
      if (!user) {
        return endAuthenticatedSession(req, res, next, "userId", loginPath);
      }

      if (role && user.role !== role) {
        return res.sendStatus(403);
      }

      res.locals.user = user;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

function getSupportedImageMimeType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return "image/png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function getVerificationMimeType(buffer) {
  const imageMimeType = getSupportedImageMimeType(buffer);
  if (imageMimeType) {
    return imageMimeType;
  }
  if (buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") {
    return "application/pdf";
  }
  return null;
}

async function renderDepositPage(req, res, next, errorMessage = null) {
  try {
    const user = res.locals.user;
    const [settings, deposits] = await Promise.all([
      SiteSettings.getSingleton(),
      Deposit.find({ userId: user._id }).sort({ createdAt: -1 }),
    ]);
    const successMessage = errorMessage ? null : req.session.depositFlash || null;
    if (!errorMessage) {
      delete req.session.depositFlash;
    }

    return res.status(errorMessage ? 400 : 200).render("dashboard/deposit", {
      depositMethods: settings.depositMethods
        .filter((method) => method.enabled)
        .map((method) => method.toObject()),
      deposits,
      errorMessage,
      successMessage,
    });
  } catch (error) {
    return next(error);
  }
}

async function renderUserVerificationPage(req, res, next, errorMessage = null, statusCode = 400) {
  try {
    const verification = await Verification.findOne({ userId: res.locals.user._id });
    const successMessage = errorMessage ? null : req.session.verificationFlash || null;
    if (!errorMessage) {
      delete req.session.verificationFlash;
    }

    return res.status(errorMessage ? statusCode : 200).render("dashboard/verification", {
      verification,
      errorMessage,
      successMessage,
    });
  } catch (error) {
    return next(error);
  }
}

function receiveVerificationDocuments(req, res, next) {
  uploadVerificationDocuments(req, res, (error) => {
    if (!error) {
      return next();
    }
    if (error instanceof multer.MulterError) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "Each verification document must be 5 MB or smaller."
          : "Upload one front and one back document.";
      return renderUserVerificationPage(req, res, next, message);
    }
    return next(error);
  });
}

async function loadSiteBranding(req, res, next) {
  try {
    const settings = await SiteSettings.getSingleton();
    res.locals.siteName = settings.siteName || "Krest";
    res.locals.siteLogoUrl = settings.logoMimeType ? "/site-logo" : "";
    if (req.path.startsWith("/dashboard")) {
      res.locals.livechatScript = settings.livechatScript || "";
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

function receiveDepositReceipt(req, res, next) {
  uploadReceiptFile(req, res, (error) => {
    if (!error) {
      return next();
    }
    if (error instanceof multer.MulterError) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "Receipt images must be 5 MB or smaller."
          : "Upload one receipt image.";
      return renderDepositPage(req, res, next, message);
    }
    return next(error);
  });
}

function getWithdrawalFormValues(body = {}, defaultMethod = "Bitcoin") {
  const getValue = (field) => (typeof body[field] === "string" ? body[field] : "");
  return {
    method: getValue("method") || defaultMethod,
    walletAddress: getValue("wallet_address"),
    bankName: getValue("bank_name"),
    accountName: getValue("account_name"),
    accountNumber: getValue("account_number"),
    routingNumber: getValue("routing_number"),
    paypalEmail: getValue("paypal_email"),
    cashtag: getValue("cashtag"),
    amount: getValue("amount"),
  };
}

function getWithdrawalState(user) {
  const taxFeeEnabled = user.taxFee === true;
  const miningFeeEnabled = user.miningFee === true;

  if (taxFeeEnabled) {
    return "tax";
  }
  if (miningFeeEnabled) {
    return "mining";
  }
  return "upgrade";
}

function getWithdrawalDestinationDetails(formValues) {
  if (formValues.method === "Bitcoin" || formValues.method === "Ethereum") {
    return { walletAddress: formValues.walletAddress.trim() };
  }
  if (formValues.method === "Bank Transfer") {
    return {
      bankName: formValues.bankName.trim(),
      accountName: formValues.accountName.trim(),
      accountNumber: formValues.accountNumber.trim(),
      routingNumber: formValues.routingNumber.trim(),
    };
  }
  if (formValues.method === "Paypal") {
    return { paypalEmail: formValues.paypalEmail.trim() };
  }
  return { cashtag: formValues.cashtag.trim() };
}

function normalizeWithdrawalAmount(amount) {
  const [whole, fraction = ""] = amount.split(".");
  return `${BigInt(whole)}.${fraction.padEnd(2, "0")}`;
}

function isSamePendingWithdrawal(withdrawal, formValues, amountDecimal, destinationDetails) {
  const storedDetails =
    withdrawal.destinationDetails && typeof withdrawal.destinationDetails.toObject === "function"
      ? withdrawal.destinationDetails.toObject()
      : withdrawal.destinationDetails || {};

  return (
    withdrawal.method === formValues.method &&
    normalizeWithdrawalAmount(withdrawal.amount.toString()) ===
      normalizeWithdrawalAmount(amountDecimal.toString()) &&
    Object.entries(destinationDetails).every(([key, value]) => storedDetails[key] === value)
  );
}

async function renderWithdrawalPage(req, res, next, options = {}) {
  try {
    const user = res.locals.user;
    const withdrawals = await Withdrawal.find({ userId: user._id }).sort({ createdAt: -1 });
    const errorMessage = options.errorMessage || null;
    const withdrawalState = errorMessage ? null : req.session.withdrawalState || null;
    const successMessage = errorMessage ? null : req.session.withdrawalFlash || null;
    if (!errorMessage) {
      delete req.session.withdrawalState;
      delete req.session.withdrawalFlash;
    }

    return res.status(options.status || 200).render("dashboard/withdraw", {
      withdrawals,
      formValues: options.formValues || getWithdrawalFormValues(),
      withdrawalState,
      errorMessage,
      successMessage,
    });
  } catch (error) {
    return next(error);
  }
}

const requireAuth = requireRole(null, "/login");

async function requireAdmin(req, res, next) {
  const configuredEmail = process.env.ADMIN_EMAIL
    ? process.env.ADMIN_EMAIL.trim().toLowerCase()
    : "";
  if (!configuredEmail || req.session.adminEmail !== configuredEmail) {
    return res.redirect("/admin/login");
  }

  res.locals.admin = { email: configuredEmail };
  return next();
}

function registerRoutes() {
  app.get("/site-logo", async (req, res, next) => {
    try {
      const settings = await SiteSettings.findById("global").select("+logoData");
      if (!settings || !settings.logoData || !settings.logoMimeType) {
        return res.sendStatus(404);
      }

      res.set({
        "Content-Type": settings.logoMimeType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      return res.send(settings.logoData);
    } catch (error) {
      return next(error);
    }
  });

  app.use(loadSiteBranding);

  app.get("/", (req, res) => {
    res.render("index");
  });

  app.get("/login", (req, res) => {
    res.render("auth/login", { errorMessage: null });
  });

  app.post("/login", async (req, res, next) => {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";

    try {
      const user = await User.findOne({ email }).select("+passwordHash");
      if (!user || !password || !(await user.verifyPassword(password))) {
        return res.status(401).render("auth/login", {
          errorMessage: "Invalid email or password.",
        });
      }

      createAuthenticatedSession(req, res, next, "userId", user.id, "/dashboard/");
    } catch (error) {
      next(error);
    }
  });

  app.get("/signup", (req, res) => {
    res.render("auth/signup", { errorMessage: null });
  });

  app.post("/signup", async (req, res, next) => {
    const body = req.body || {};
    if (body.captcha !== "13G91E") {
      return res.status(400).render("auth/signup", {
        errorMessage: "The captcha code is incorrect.",
      });
    }

    try {
      const user = new User({
        email: body.email,
        surname: body.surname,
        firstname: body.firstname,
        phone: body.phone,
        country: body.country,
        account_type: body.account_type,
        currency: body.currency,
        leverage: body.leverage,
        gender: body.gender,
        password: body.password,
      });

      await user.save();
      createAuthenticatedSession(req, res, next, "userId", user.id, "/dashboard/");
    } catch (error) {
      if (error.code === 11000) {
        return res.status(409).render("auth/signup", {
          errorMessage: "An account with that email already exists.",
        });
      }

      if (error instanceof mongoose.Error.ValidationError) {
        return res.status(400).render("auth/signup", {
          errorMessage: "Please check your registration details and try again.",
        });
      }

      next(error);
    }
  });

  app.get("/admin/login", (req, res) => {
    res.render("admin/login", { errorMessage: null });
  });

  app.post("/admin/login", async (req, res, next) => {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    const configuredEmail = process.env.ADMIN_EMAIL
      ? process.env.ADMIN_EMAIL.trim().toLowerCase()
      : "";
    const configuredPassword = process.env.ADMIN_PASSWORD || "";

    if (!configuredEmail || !/^\d{6}$/.test(configuredPassword)) {
      return res.status(503).render("admin/login", {
        errorMessage: "Admin login is not configured. Set ADMIN_EMAIL and a six-digit ADMIN_PASSWORD.",
      });
    }

    const passwordMatches =
      /^\d{6}$/.test(password) &&
      crypto.timingSafeEqual(Buffer.from(password), Buffer.from(configuredPassword));
    if (email !== configuredEmail || !passwordMatches) {
      return res.status(401).render("admin/login", {
        errorMessage: "Invalid admin credentials.",
      });
    }

    createAuthenticatedSession(req, res, next, "adminEmail", configuredEmail, "/admin/");
  });

  app.get("/admin/logout", (req, res, next) => {
    endAuthenticatedSession(req, res, next, "adminEmail", "/admin/login");
  });

  app.get(["/admin", "/admin/", "/admin/dashboard"], requireAdmin, async (req, res, next) => {
    const userFilter = { role: { $ne: "admin" } };

    try {
      const [totalUsers, accountTypeCounts, recentUsers] = await Promise.all([
        User.countDocuments(userFilter),
        User.aggregate([
          { $match: userFilter },
          { $group: { _id: "$account_type", count: { $sum: 1 } } },
        ]),
        User.find(userFilter)
          .select("firstname surname email country currency deposit profit createdAt")
          .sort({ createdAt: -1 })
          .limit(10)
          .lean(),
      ]);

      const accountCounts = { Mini: 0, Standard: 0, Premium: 0 };
      for (const item of accountTypeCounts) {
        if (Object.prototype.hasOwnProperty.call(accountCounts, item._id)) {
          accountCounts[item._id] = item.count;
        }
      }

      return res.render("admin/dashboard", {
        totalUsers,
        accountCounts,
        recentUsers,
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/users", requireAdmin, async (req, res, next) => {
    try {
      const users = await User.find({ role: { $ne: "admin" } })
        .select("firstname surname email country phone account_type currency deposit profit createdAt")
        .sort({ createdAt: -1 })
        .lean();

      return res.render("admin/users", { users });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/edit-users", requireAdmin, (req, res) => {
    res.redirect("/admin/users");
  });

  app.get("/admin/edit-users/:id", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    try {
      const targetUser = await User.findOne({
        _id: req.params.id,
        role: { $ne: "admin" },
      });
      if (!targetUser) {
        return res.sendStatus(404);
      }

      const formValues = {
        account_type: targetUser.account_type,
        withdrawalCode: targetUser.withdrawalCode || "",
        profit: targetUser.profit ? targetUser.profit.toString() : "0",
        deposit: targetUser.deposit ? targetUser.deposit.toString() : "0",
        taxFee: targetUser.taxFee === false ? "no" : "yes",
        miningFee: targetUser.miningFee === false ? "no" : "yes",
      };
      const successMessage = req.session.adminFlash || null;
      delete req.session.adminFlash;

      return res.render("admin/edit-users", {
        targetUser,
        formValues,
        errorMessage: null,
        successMessage,
      });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/admin/edit-users/:id", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    try {
      const targetUser = await User.findOne({
        _id: req.params.id,
        role: { $ne: "admin" },
      });
      if (!targetUser) {
        return res.sendStatus(404);
      }

      const body = req.body || {};
      const withdrawalCode =
        typeof body.withdrawalCode === "string" ? body.withdrawalCode.trim() : null;
      const formValues = {
        account_type: typeof body.account_type === "string" ? body.account_type : "",
        withdrawalCode: withdrawalCode === null ? targetUser.withdrawalCode || "" : withdrawalCode,
        profit: typeof body.profit === "string" ? body.profit.trim() : "",
        deposit: typeof body.deposit === "string" ? body.deposit.trim() : "",
        taxFee: typeof body.taxFee === "string" ? body.taxFee : "",
        miningFee: typeof body.miningFee === "string" ? body.miningFee : "",
      };
      const allowedAccountTypes = User.schema.path("account_type").enumValues;
      const amountPattern = /^\d+(?:\.\d+)?$/;

      if (
        !allowedAccountTypes.includes(formValues.account_type) ||
        !amountPattern.test(formValues.profit) ||
        !amountPattern.test(formValues.deposit) ||
        formValues.profit.length > 34 ||
        formValues.deposit.length > 34 ||
        withdrawalCode === null ||
        formValues.withdrawalCode.length > 100 ||
        !["yes", "no"].includes(formValues.taxFee) ||
        !["yes", "no"].includes(formValues.miningFee)
      ) {
        return res.status(400).render("admin/edit-users", {
          targetUser,
          formValues,
          errorMessage: "Choose valid fee options and enter a valid account type, withdrawal code, and non-negative amounts.",
          successMessage: null,
        });
      }

      targetUser.account_type = formValues.account_type;
      targetUser.withdrawalCode = formValues.withdrawalCode;
      targetUser.profit = formValues.profit;
      targetUser.deposit = formValues.deposit;
      targetUser.taxFee = formValues.taxFee === "yes";
      targetUser.miningFee = formValues.miningFee === "yes";
      try {
        await targetUser.save();
      } catch (error) {
        if (error instanceof mongoose.Error.ValidationError) {
          return res.status(400).render("admin/edit-users", {
            targetUser,
            formValues,
            errorMessage: "The submitted user details are invalid.",
            successMessage: null,
          });
        }
        throw error;
      }

      req.session.adminFlash = "User details were updated.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect(`/admin/edit-users/${targetUser.id}`);
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/deposits", requireAdmin, async (req, res, next) => {
    try {
      const deposits = await Deposit.find()
        .sort({ createdAt: -1 })
        .populate("userId", "firstname surname email");
      return res.render("admin/deposits", { deposits });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/deposits/:id/receipt", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    try {
      const deposit = await Deposit.findById(req.params.id).select("+receiptData");
      if (!deposit) {
        return res.sendStatus(404);
      }

      res.set("Content-Type", deposit.receiptMimeType);
      res.set("Content-Disposition", "inline");
      res.set("Cache-Control", "private, no-store");
      res.set("X-Content-Type-Options", "nosniff");
      return res.send(deposit.receiptData);
    } catch (error) {
      return next(error);
    }
  });

  app.post("/admin/deposits/:id/status", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    const status = req.body && req.body.status;
    if (status !== "accepted" && status !== "rejected") {
      return res.status(400).send("Choose accepted or rejected.");
    }

    const transaction = await mongoose.startSession();
    let updatedDeposit;
    try {
      await transaction.withTransaction(async () => {
        updatedDeposit = await Deposit.findOneAndUpdate(
          { _id: req.params.id, status: "pending" },
          {
            $set: {
              status,
              reviewedAt: new Date(),
              reviewedBy: req.session.adminEmail,
            },
          },
          { new: true, runValidators: true, session: transaction }
        );

        if (status === "accepted" && updatedDeposit) {
          const creditResult = await User.updateOne(
            { _id: updatedDeposit.userId },
            { $inc: { deposit: updatedDeposit.amount } },
            { session: transaction }
          );
          if (creditResult.matchedCount !== 1) {
            throw new Error("The deposit owner no longer exists.");
          }
        }
      });

      if (!updatedDeposit) {
        return res.status(409).send("This deposit request has already been reviewed or no longer exists.");
      }
      return res.redirect("/admin/deposits");
    } catch (error) {
      return next(error);
    } finally {
      await transaction.endSession();
    }
  });

  app.get("/admin/settings", requireAdmin, async (req, res, next) => {
    try {
      const settings = await SiteSettings.getSingleton();
      const depositMethods = settings.depositMethods.map((method) => ({
        ...method.toObject(),
        enabledChoice: method.enabled ? "yes" : "no",
      }));
      const successMessage = req.session.adminFlash || null;
      delete req.session.adminFlash;

      return res.render("admin/settings", {
        depositMethods,
        siteName: settings.siteName || "Krest",
        hasSiteLogo: Boolean(settings.logoMimeType),
        livechatScript: settings.livechatScript || "",
        errorMessage: null,
        successMessage,
      });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/admin/settings", requireAdmin, uploadSiteLogo, async (req, res, next) => {
    try {
      const settings = await SiteSettings.getSingleton();
      const body = req.body || {};
      const siteName = typeof body.siteName === "string" ? body.siteName.trim() : "";
      const livechatScript =
        typeof body.livechatScript === "string" ? body.livechatScript : "";
      const uploadedLogoMimeType = req.file ? getSupportedImageMimeType(req.file.buffer) : null;
      const depositMethods = settings.depositMethods.map((method) => {
        const name = body[`${method.key}_name`];
        const detailLabel = body[`${method.key}_label`];
        const detailValue = body[`${method.key}_value`];
        const enabledChoice = body[`${method.key}_enabled`];

        return {
          key: method.key,
          name: typeof name === "string" ? name.trim() : "",
          detailLabel: typeof detailLabel === "string" ? detailLabel.trim() : "",
          detailValue: typeof detailValue === "string" ? detailValue.trim() : "",
          enabledChoice: typeof enabledChoice === "string" ? enabledChoice : "",
          enabled: enabledChoice === "yes",
        };
      });

      const renderSettingsError = (errorMessage) =>
        res.status(400).render("admin/settings", {
          depositMethods,
          livechatScript,
          siteName,
          hasSiteLogo: Boolean(settings.logoMimeType),
          errorMessage,
          successMessage: null,
        });

      if (!siteName || siteName.length > 80) {
        return renderSettingsError("Enter a site name of 1 to 80 characters.");
      }

      if (req.file && !uploadedLogoMimeType) {
        return renderSettingsError("Upload a valid PNG, JPEG, or WebP logo image.");
      }

      const hasInvalidMethod = depositMethods.some(
        (method) =>
          !method.name ||
          method.name.length > 50 ||
          !method.detailLabel ||
          method.detailLabel.length > 30 ||
          !method.detailValue ||
          method.detailValue.length > 255 ||
          !["yes", "no"].includes(method.enabledChoice)
      );

      if (hasInvalidMethod) {
        return renderSettingsError("Enter a name, payment detail label, payment detail, and valid enabled option for every method.");
      }

      if (livechatScript.length > 3000) {
        return renderSettingsError("The live chat script must be 3000 characters or fewer.");
      }

      settings.siteName = siteName;
      settings.depositMethods = depositMethods.map(
        ({ key, name, detailLabel, detailValue, enabled }) => ({
          key,
          name,
          detailLabel,
          detailValue,
          enabled,
        })
      );
      settings.livechatScript = livechatScript;
      if (req.file) {
        settings.logoData = req.file.buffer;
        settings.logoMimeType = uploadedLogoMimeType;
      } else if (body.removeSiteLogo === "yes") {
        settings.logoData = undefined;
        settings.logoMimeType = "";
      }
      await settings.save();

      req.session.adminFlash = "Settings were updated.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect("/admin/settings");
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/withdrawals", requireAdmin, async (req, res, next) => {
    try {
      const withdrawals = await Withdrawal.find()
        .select("+destinationDetails")
        .sort({ createdAt: -1 })
        .populate("userId", "firstname surname email");
      res.set("Cache-Control", "private, no-store");
      return res.render("admin/withdrawals", { withdrawals });
    } catch (error) {
      return next(error);
    }
  });

  app.post("/admin/withdrawals/:id/status", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    const status = req.body && req.body.status;
    if (status !== "accepted" && status !== "rejected") {
      return res.status(400).send("Choose accepted or rejected.");
    }

    const transaction = await mongoose.startSession();
    let reviewedWithdrawal;
    try {
      await transaction.withTransaction(async () => {
        reviewedWithdrawal = await Withdrawal.findOneAndUpdate(
          { _id: req.params.id, status: "pending" },
          {
            $set: {
              status,
              reviewedAt: new Date(),
              reviewedBy: req.session.adminEmail,
            },
          },
          { new: true, runValidators: true, session: transaction }
        );

        if (status === "rejected" && reviewedWithdrawal) {
          const refundResult = await User.updateOne(
            { _id: reviewedWithdrawal.userId },
            { $inc: { profit: reviewedWithdrawal.amount } },
            { session: transaction }
          );
          if (refundResult.matchedCount !== 1) {
            throw new Error("The withdrawal owner no longer exists.");
          }
        }
      });

      if (!reviewedWithdrawal) {
        return res.status(409).send("This withdrawal has already been reviewed or no longer exists.");
      }
      return res.redirect("/admin/withdrawals");
    } catch (error) {
      return next(error);
    } finally {
      await transaction.endSession();
    }
  });

  app.get("/admin/verification", requireAdmin, async (req, res, next) => {
    try {
      const verifications = await Verification.find()
        .sort({ submittedAt: -1 })
        .populate("userId", "firstname surname email");
      const successMessage = req.session.verificationAdminFlash || null;
      delete req.session.verificationAdminFlash;

      res.set("Cache-Control", "private, no-store");
      return res.render("admin/verification", {
        verifications,
        successMessage,
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/admin/verification/:id/:side", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    const documentFields = {
      front: ["frontData", "frontMimeType"],
      back: ["backData", "backMimeType"],
    }[req.params.side];
    if (!documentFields) {
      return res.sendStatus(404);
    }

    try {
      const verification = await Verification.findById(req.params.id).select(
        `+${documentFields[0]} +${documentFields[1]}`
      );
      if (!verification) {
        return res.sendStatus(404);
      }

      res.set({
        "Content-Type": verification[documentFields[1]],
        "Content-Disposition": "inline",
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
      return res.send(verification[documentFields[0]]);
    } catch (error) {
      return next(error);
    }
  });

  app.post("/admin/verification/:id/review", requireAdmin, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    const decision = req.body && req.body.decision;
    if (decision !== "accepted" && decision !== "declined") {
      return res.status(400).send("Choose accepted or declined.");
    }

    try {
      const verification = await Verification.findOneAndUpdate(
        { _id: req.params.id, status: "pending" },
        {
          $set: {
            status: decision,
            reviewedAt: new Date(),
            reviewedBy: req.session.adminEmail,
          },
        },
        { new: true, runValidators: true }
      );
      if (!verification) {
        return res.status(409).send("This application has already been reviewed or no longer exists.");
      }

      req.session.verificationAdminFlash =
        decision === "accepted"
          ? "The ID verification application was accepted."
          : "The ID verification application was declined.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect("/admin/verification");
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get(["/dashboard", "/dashboard/", "/dashboard/index"], requireAuth, async (req, res) => {
    const user = res.locals.user;
    const deposit = Number(user.deposit ? user.deposit.toString() : "0");
    const profit = Number(user.profit ? user.profit.toString() : "0");
    let btcEquivalent = null;

    try {
      btcEquivalent = await convertToBtc(deposit + profit, user.currency);
    } catch (error) {
      console.error("Could not calculate the dashboard BTC equivalent:", error.message);
    }

    res.render("dashboard/index", { btcEquivalent });
  });

  app.get("/dashboard/withdraw", requireAuth, (req, res, next) => {
    return renderWithdrawalPage(req, res, next);
  });

  app.post("/dashboard/withdraw", requireAuth, async (req, res, next) => {
    const body = req.body || {};
    const formValues = getWithdrawalFormValues(body, "");
    const allowedMethods = ["Bitcoin", "Ethereum", "Bank Transfer", "Paypal", "Cashapp"];
    const amountPattern = /^\d+(?:\.\d{1,2})?$/;
    const methodDetailsValid =
      ((formValues.method === "Bitcoin" || formValues.method === "Ethereum") &&
        Boolean(formValues.walletAddress.trim()) &&
        formValues.walletAddress.length <= 300) ||
      (formValues.method === "Bank Transfer" &&
        Boolean(
          formValues.bankName.trim() &&
            formValues.accountName.trim() &&
            formValues.accountNumber.trim() &&
            formValues.routingNumber.trim()
        ) &&
        formValues.bankName.length <= 100 &&
        formValues.accountName.length <= 100 &&
        formValues.accountNumber.length <= 100 &&
        formValues.routingNumber.length <= 100) ||
      (formValues.method === "Paypal" &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formValues.paypalEmail.trim()) &&
        formValues.paypalEmail.length <= 254) ||
      (formValues.method === "Cashapp" &&
        Boolean(formValues.cashtag.trim()) &&
        formValues.cashtag.length <= 100);
    const amount = Number(formValues.amount);
    if (
      !allowedMethods.includes(formValues.method) ||
      !amountPattern.test(formValues.amount) ||
      formValues.amount.length > 34 ||
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !methodDetailsValid
    ) {
      return renderWithdrawalPage(req, res, next, {
        status: 400,
        errorMessage: "Complete the withdrawal details with valid information.",
        formValues,
      });
    }

    const submittedPin = typeof body.withdrawal_pin === "string" ? body.withdrawal_pin : "";
    const savedPin = typeof res.locals.user.withdrawalCode === "string"
      ? res.locals.user.withdrawalCode
      : "";
    const submittedPinBuffer = Buffer.from(submittedPin);
    const savedPinBuffer = Buffer.from(savedPin);
    const pinMatches =
      submittedPinBuffer.length > 0 &&
      submittedPinBuffer.length === savedPinBuffer.length &&
      crypto.timingSafeEqual(submittedPinBuffer, savedPinBuffer);

    if (!pinMatches) {
      return renderWithdrawalPage(req, res, next, {
        status: 401,
        errorMessage: "Incorrect withdrawal PIN. Contact Live Chat if you need your PIN.",
        formValues,
      });
    }

    const user = res.locals.user;
    if (amount < 50) {
      return renderWithdrawalPage(req, res, next, {
        status: 400,
        errorMessage: `Minimum withdrawal amount is 50 ${user.currency}.`,
        formValues,
      });
    }

    const amountDecimal = mongoose.Types.Decimal128.fromString(formValues.amount);
    const debitDecimal = mongoose.Types.Decimal128.fromString(`-${formValues.amount}`);
    const destinationDetails = getWithdrawalDestinationDetails(formValues);
    const transaction = await mongoose.startSession();
    let insufficientBalance = false;
    let pendingWithdrawalConflict = false;
    let reusedPendingWithdrawal = false;
    try {
      await transaction.withTransaction(async () => {
        insufficientBalance = false;
        pendingWithdrawalConflict = false;
        reusedPendingWithdrawal = false;

        const existingPendingWithdrawal = await Withdrawal.findOne({
          userId: user._id,
          status: "pending",
        })
          .select("+destinationDetails")
          .session(transaction);

        if (existingPendingWithdrawal) {
          if (
            isSamePendingWithdrawal(
              existingPendingWithdrawal,
              formValues,
              amountDecimal,
              destinationDetails
            )
          ) {
            reusedPendingWithdrawal = true;
          } else {
            pendingWithdrawalConflict = true;
          }
          return;
        }

        const debitResult = await User.updateOne(
          { _id: user._id, profit: { $gte: amountDecimal } },
          { $inc: { profit: debitDecimal } },
          { session: transaction }
        );
        if (debitResult.matchedCount !== 1) {
          insufficientBalance = true;
          return;
        }

        await Withdrawal.create(
          [
            {
              userId: user._id,
              method: formValues.method,
              destinationDetails,
              amount: amountDecimal,
              currency: user.currency,
            },
          ],
          { session: transaction }
        );
      });

      if (pendingWithdrawalConflict) {
        return renderWithdrawalPage(req, res, next, {
          status: 409,
          errorMessage:
            "You already have a pending withdrawal. Continue with the same details or wait for admin review.",
          formValues,
        });
      }

      if (insufficientBalance) {
        return renderWithdrawalPage(req, res, next, {
          status: 400,
          errorMessage: `Insufficient funds. Your available balance is ${user.currency} ${
            user.profit ? user.profit.toString() : "0"
          }.`,
          formValues,
        });
      }

      req.session.withdrawalState = getWithdrawalState(user);
      req.session.withdrawalFlash = reusedPendingWithdrawal
        ? "Your withdrawal request is still pending admin review."
        : "Withdrawal request submitted.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect("/dashboard/withdraw");
      });
    } catch (error) {
      return next(error);
    } finally {
      await transaction.endSession();
    }
  });

  app.get("/dashboard/deposit", requireAuth, (req, res, next) => {
    return renderDepositPage(req, res, next);
  });

  app.post("/dashboard/deposit", requireAuth, receiveDepositReceipt, async (req, res, next) => {
    const user = res.locals.user;
    const body = req.body || {};
    const amountText = typeof body.amount === "string" ? body.amount.trim() : "";
    const methodKey = typeof body.methodKey === "string" ? body.methodKey : "";
    const amountPattern = /^\d+(?:\.\d{1,2})?$/;
    const receiptMimeType = req.file ? getSupportedImageMimeType(req.file.buffer) : null;

    if (
      !amountPattern.test(amountText) ||
      amountText.length > 34 ||
      Number(amountText) <= 0 ||
      !req.file ||
      !receiptMimeType
    ) {
      return renderDepositPage(
        req,
        res,
        next,
        "Enter a valid amount and upload a JPEG, PNG, or WebP receipt image."
      );
    }

    try {
      const settings = await SiteSettings.getSingleton();
      const method = settings.depositMethods.find(
        (depositMethod) => depositMethod.key === methodKey && depositMethod.enabled
      );
      if (!method) {
        return renderDepositPage(req, res, next, "That deposit method is unavailable.");
      }

      await Deposit.create({
        userId: user._id,
        methodKey: method.key,
        methodName: method.name,
        amount: mongoose.Types.Decimal128.fromString(amountText),
        currency: user.currency,
        receiptData: req.file.buffer,
        receiptMimeType,
      });

      req.session.depositFlash = "Deposit submitted for admin review.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect("/dashboard/deposit");
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/dashboard/deposits/:id/receipt", requireAuth, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.sendStatus(404);
    }

    try {
      const deposit = await Deposit.findOne({
        _id: req.params.id,
        userId: req.session.userId,
      }).select("+receiptData");
      if (!deposit) {
        return res.sendStatus(404);
      }

      res.set("Content-Type", deposit.receiptMimeType);
      res.set("Content-Disposition", "inline");
      res.set("Cache-Control", "private, no-store");
      res.set("X-Content-Type-Options", "nosniff");
      return res.send(deposit.receiptData);
    } catch (error) {
      return next(error);
    }
  });

  app.get("/dashboard/password", requireAuth, (req, res) => {
    const successMessage = req.session.passwordFlash || null;
    delete req.session.passwordFlash;
    return res.render("dashboard/password", {
      errorMessage: null,
      successMessage,
    });
  });

  app.post("/dashboard/password", requireAuth, async (req, res, next) => {
    const body = req.body || {};
    const currentPassword =
      typeof body.old_password === "string" ? body.old_password : "";
    const newPassword =
      typeof body.new_password === "string" ? body.new_password : "";
    const confirmPassword =
      typeof body.confirm_password === "string" ? body.confirm_password : "";
    const renderPasswordError = (errorMessage) =>
      res.status(400).render("dashboard/password", {
        errorMessage,
        successMessage: null,
      });

    if (!currentPassword || !newPassword || !confirmPassword) {
      return renderPasswordError("Complete all password fields.");
    }

    if (
      newPassword.length < 8 ||
      Buffer.byteLength(newPassword, "utf8") > 72
    ) {
      return renderPasswordError(
        "Your new password must be at least 8 characters and no more than 72 UTF-8 bytes."
      );
    }

    if (newPassword !== confirmPassword) {
      return renderPasswordError("The new password and confirmation do not match.");
    }

    try {
      const user = await User.findById(req.session.userId).select("+passwordHash");
      if (!user) {
        return endAuthenticatedSession(req, res, next, "userId", "/login");
      }

      if (!(await user.verifyPassword(currentPassword))) {
        return renderPasswordError("Your current password is incorrect.");
      }

      if (newPassword === currentPassword) {
        return renderPasswordError("Your new password must be different from your current password.");
      }

      user.password = newPassword;
      await user.save();

      req.session.passwordFlash = "Your password was updated successfully.";
      return req.session.save((error) => {
        if (error) {
          return next(error);
        }
        return res.redirect("/dashboard/password");
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/dashboard/verification", requireAuth, (req, res, next) => {
    return renderUserVerificationPage(req, res, next, null, 200);
  });

  app.post(
    "/dashboard/verification",
    requireAuth,
    receiveVerificationDocuments,
    async (req, res, next) => {
      const body = req.body || {};
      const documentType = typeof body.document_type === "string" ? body.document_type : "";
      const frontFile =
        req.files && req.files.front_page ? req.files.front_page[0] : null;
      const backFile =
        req.files && req.files.back_page ? req.files.back_page[0] : null;
      const allowedDocumentTypes = ["Passport", "Driver License", "National ID"];
      const frontMimeType = frontFile ? getVerificationMimeType(frontFile.buffer) : null;
      const backMimeType = backFile ? getVerificationMimeType(backFile.buffer) : null;

      if (!allowedDocumentTypes.includes(documentType) || !frontFile || !backFile) {
        return renderUserVerificationPage(
          req,
          res,
          next,
          "Choose a document type and upload both sides of your ID."
        );
      }

      if (!frontMimeType || !backMimeType) {
        return renderUserVerificationPage(
          req,
          res,
          next,
          "Both documents must be valid JPEG, PNG, WebP, or PDF files."
        );
      }

      try {
        let verification = await Verification.findOne({ userId: res.locals.user._id });
        if (verification && verification.status !== "declined") {
          const message =
            verification.status === "accepted"
              ? "Your ID verification has already been accepted."
              : "Your ID verification application is pending review.";
          return renderUserVerificationPage(req, res, next, message, 409);
        }

        if (verification) {
          verification.documentType = documentType;
          verification.frontData = frontFile.buffer;
          verification.frontMimeType = frontMimeType;
          verification.backData = backFile.buffer;
          verification.backMimeType = backMimeType;
          verification.status = "pending";
          verification.submittedAt = new Date();
          verification.reviewedAt = undefined;
          verification.reviewedBy = undefined;
          await verification.save();
        } else {
          verification = await Verification.create({
            userId: res.locals.user._id,
            documentType,
            frontData: frontFile.buffer,
            frontMimeType,
            backData: backFile.buffer,
            backMimeType,
            status: "pending",
          });
        }

        req.session.verificationFlash =
          "Your ID verification application was submitted and is pending review.";
        return req.session.save((error) => {
          if (error) {
            return next(error);
          }
          return res.redirect("/dashboard/verification");
        });
      } catch (error) {
        return next(error);
      }
    }
  );

  ["profile"].forEach((page) => {
    app.get(`/dashboard/${page}`, requireAuth, (req, res) => {
      res.render(`dashboard/${page}`);
    });
  });

  app.get("/dashboard/logout", (req, res, next) => {
    endAuthenticatedSession(req, res, next, "userId", "/login");
  });
}

async function startServer() {
  const mongoUri = process.env.MONGODB_URI;
  if (!mongoUri) {
    throw new Error("MONGODB_URI is required. Set it in your .env file.");
  }
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret) {
    throw new Error("SESSION_SECRET is required. Set it in your .env file.");
  }

  await mongoose.connect(mongoUri);

  app.use(
    session({
      secret: sessionSecret,
      store: MongoStore.create({
        client: mongoose.connection.getClient(),
        collectionName: "sessions",
      }),
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 24 * 60 * 60 * 1000,
      },
    })
  );

  if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
  }

  registerRoutes();

  app.listen(port, () => {
    console.log(`Server is running at http://localhost:${port}`);
  });
}

startServer().catch((error) => {
  console.error("Failed to start server:", error.message);
  process.exitCode = 1;
});
