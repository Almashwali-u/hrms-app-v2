# HRMS App v2.0 — نظام إدارة الموارد البشرية والمبيعات

**شركة عواض سعد الثبيتي للعناية بالبشرة والتجميل**

---

## هيكل المشروع

```
hrms-app/
├── server.js                    ← نقطة الدخول الرئيسية
├── package.json
├── render.yaml                  ← إعداد النشر على Render.com
├── .env.example                 ← مثال على متغيرات البيئة
├── .gitignore
│
├── src/
│   ├── config/
│   │   ├── index.js             ← جميع الإعدادات والثوابت
│   │   └── database.js          ← إعداد SQLite وإنشاء الجداول
│   │
│   ├── utils/
│   │   ├── dateUtils.js         ← دوال التاريخ والوقت
│   │   └── helpers.js           ← دوال مساعدة عامة
│   │
│   ├── services/
│   │   └── emailService.js      ← خدمة إرسال الإيميل (Gmail SMTP)
│   │
│   ├── middlewares/
│   │   └── auth.js              ← صلاحيات + CSRF + Rate Limiting
│   │
│   ├── views/
│   │   └── layout.js            ← القالب الرئيسي للصفحات
│   │
│   └── jobs/
│       └── backgroundJobs.js    ← المهام المجدولة في الخلفية
│
└── public/
    ├── css/
    │   └── app.css              ← CSS موحد (Light/Dark Mode)
    ├── js/
    │   └── app.js               ← JavaScript (Toast + Charts + AJAX)
    └── images/
        └── logo.png             ← شعار الشركة
```

---

## المميزات الجديدة في v2.0

| الميزة | الوصف |
|--------|-------|
| **تصميم عالمي** | Sidebar ثابت + Header علوي + تصميم متجاوب لجميع الأجهزة |
| **Dark Mode** | وضع ليلي احترافي مع حفظ التفضيل |
| **Toast Notifications** | إشعارات منبثقة أنيقة بدلاً من alerts المتصفح |
| **رسوم بيانية** | Chart.js لعرض المبيعات والأرباح والحضور |
| **Sidebar ذكي** | يعرض القائمة المناسبة لكل دور (مدير/موظف) |
| **CSS موحد** | ملف CSS واحد بدلاً من CSS مكرر في كل صفحة |
| **هيكل MVC** | كود منظم في ملفات منفصلة يسهل صيانتها |

---

## النشر على Render.com

### الخطوة 1: رفع الكود على GitHub

```bash
git init
git add .
git commit -m "HRMS App v2.0"
git remote add origin https://github.com/YOUR_USERNAME/hrms-app.git
git push -u origin main
```

### الخطوة 2: إنشاء Web Service على Render

1. اذهب إلى [render.com](https://render.com) وسجّل دخولك
2. اضغط **New** → **Web Service**
3. اربط مستودع GitHub الخاص بك
4. الإعدادات:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Environment:** `Node`
   - **Region:** Frankfurt (الأقرب للسعودية)

### الخطوة 3: إضافة Disk للبيانات

في صفحة الـ Service، اذهب إلى **Disks** وأضف:
- **Name:** `hrms-data`
- **Mount Path:** `/opt/render/project/src/data`
- **Size:** 1 GB

### الخطوة 4: إضافة متغيرات البيئة

في **Environment** أضف المتغيرات التالية:

| المتغير | القيمة |
|---------|--------|
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | كلمة سر عشوائية طويلة |
| `DB_PATH` | `/opt/render/project/src/data/attendance.db` |
| `SMTP_USER` | بريدك الإلكتروني (Gmail) |
| `SMTP_PASS` | كلمة مرور التطبيق (App Password) |
| `ADMIN_EMAIL` | بريد المدير |
| `PUBLIC_BASE_URL` | `https://your-app.onrender.com` |
| `TRENDYOL_SUPPLIER_ID` | معرف المورد في ترينديول |
| `TRENDYOL_API_KEY` | مفتاح API ترينديول |
| `TRENDYOL_API_SECRET` | سر API ترينديول |
| `RUN_BACKGROUND_JOBS` | `1` |

---

## التشغيل المحلي

```bash
# 1. نسخ ملف البيئة
cp .env.example .env

# 2. تعديل .env بالقيم الحقيقية
nano .env

# 3. تثبيت الحزم
npm install

# 4. تشغيل التطبيق
npm start

# أو للتطوير مع إعادة التشغيل التلقائي
npm run dev
```

---

## الأدوار والصلاحيات

| الدور | الصلاحيات |
|-------|-----------|
| `admin` | كامل الصلاحيات |
| `manager` | إدارة الموظفين والتقارير |
| `accountant` | التقارير المالية |
| `employee` | الحضور والإجازات والتقارير المسموح بها |

---

## المميزات المقترحة للإضافة مستقبلاً

1. **رسوم بيانية تفاعلية** في لوحة التحكم (مبيعات شهرية، حضور يومي)
2. **تصدير PDF** للتقارير والرواتب بتصميم احترافي
3. **نظام تقييم الأداء** للموظفين شهرياً
4. **إدارة الورديات** (دعم أكثر من وردية)
5. **تنبيهات WhatsApp** عبر Twilio أو WhatsApp Business API
6. **تطبيق جوال** باستخدام React Native أو PWA متقدم

---

*تم التطوير بواسطة: محمد المشولي*
