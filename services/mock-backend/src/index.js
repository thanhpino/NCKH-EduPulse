require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const crypto = require('crypto');
const {
  DEFAULT_PASSWORD,
  hashPassword,
  sampleCourses,
  sampleStudents,
  sampleRegistrations,
} = require('./seedData');

const app = express();
const PORT = process.env.PORT || 3010;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/mock-registration';

// Middleware
app.use(cors());
app.use(express.json());

// Course Schema (6-dimension conflict attributes + capacity)
const courseSchema = new mongoose.Schema({
  courseId: { type: String, required: true, unique: true },
  subjectCode: { type: String, required: true },
  groupCode: { type: String, default: 'N01' },
  courseName: { type: String, required: true },
  credits: { type: Number, default: 3 },
  maxSlots: { type: Number, default: 40 },
  enrolled: { type: Number, default: 0 },
  instructor: { type: String, default: '' },
  room: { type: String, default: '' },
  dayOfWeek: { type: Number, default: 2 },
  periods: { type: [Number], default: [1, 2, 3] },
  studyWeeks: { type: [Number], default: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] },
  campus: { type: String, default: 'TAN_PHONG' },
  examSlot: { type: String, default: null },
  prerequisites: { type: [String], default: [] },
  coRequisites: { type: [String], default: [] },
  linkedLabCourseId: { type: String, default: null },
});

const registrationSchema = new mongoose.Schema({
  studentId: { type: String, required: true },
  courseId: { type: String, required: true },
  timestamp: { type: Date, default: Date.now },
});

const testStudentSchema = new mongoose.Schema({
  studentId: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true },
  fullName: { type: String, default: '' },
  admissionYear: { type: Number, default: 2024 },
  studyYears: { type: Number, default: 2 },
  maxTrainingYears: { type: Number, default: 7 },
  accumulatedCredits: { type: Number, default: 60 },
  requiredCreditsToGraduate: { type: Number, default: 130 },
  delayedSemesters: { type: Number, default: 0 },
  gpa: { type: Number, default: null },
  missingTranscript: { type: Boolean, default: false },
  transcript: { type: mongoose.Schema.Types.Mixed, default: [] },
  roadmap: { type: mongoose.Schema.Types.Mixed, default: [] },
});
// Compound unique index — đảm bảo 1 SV chỉ đăng ký 1 môn duy nhất 1 lần ở tầng DB (chống race condition)
registrationSchema.index({ studentId: 1, courseId: 1 }, { unique: true });

const Course = mongoose.model('Course', courseSchema);
const Registration = mongoose.model('Registration', registrationSchema);
const TestStudent = mongoose.model('TestStudent', testStudentSchema);

// Routes

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'mock-backend', timestamp: new Date().toISOString() });
});

// List courses
app.get('/api/courses', async (req, res) => {
  try {
    const courses = await Course.find();
    res.json(courses);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Atomic Register for a course (EC-01)
app.post('/api/register', async (req, res) => {
  try {
    const { studentId, courseId } = req.body;

    if (!studentId || String(studentId).trim() === '') {
      return res.status(400).json({ error: 'Registration student ID is missing or blank' });
    }
    if (!courseId || String(courseId).trim() === '') {
      return res.status(400).json({ error: 'Registration course ID is missing or blank' });
    }

    const cleanStudentId = String(studentId).trim();
    const cleanCourseId = String(courseId).trim();

    // Check duplicate registration before incrementing slot
    const existingReg = await Registration.findOne({ studentId: cleanStudentId, courseId: cleanCourseId });
    if (existingReg) {
      return res.status(409).json({ error: 'Student already registered for this course' });
    }

    // Atomic slot reservation: never allow enrolled > maxSlots
    const updatedCourse = await Course.findOneAndUpdate(
      { courseId: cleanCourseId, $expr: { $lt: ['$enrolled', '$maxSlots'] } },
      { $inc: { enrolled: 1 } },
      { new: true }
    );

    if (!updatedCourse) {
      const existingCourse = await Course.findOne({ courseId: cleanCourseId });
      if (!existingCourse) {
        return res.status(404).json({ error: 'Course not found' });
      }
      return res.status(409).json({
        error: 'Course is full',
        code: 'course_full_overflow_available',
        status: 'course_full',
        courseId: existingCourse.courseId,
        subjectCode: existingCourse.subjectCode,
      });
    }

    try {
      const registration = new Registration({ studentId: cleanStudentId, courseId: cleanCourseId });
      await registration.save();
    } catch (regErr) {
      // Rollback slot increment if duplicate race occurred
      await Course.updateOne(
        { courseId: cleanCourseId, enrolled: { $gt: 0 } },
        { $inc: { enrolled: -1 } }
      );
      if (regErr.code === 11000) {
        return res.status(409).json({ error: 'Student already registered for this course' });
      }
      throw regErr;
    }

    res.status(201).json({
      message: 'Registration successful',
      studentId: cleanStudentId,
      courseId: cleanCourseId,
      subjectCode: updatedCourse.subjectCode,
      position: updatedCourse.enrolled,
    });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Student already registered for this course' });
    }
    res.status(500).json({ error: err.message });
  }
});

// List registrations — dùng để verify flow end-to-end
// Optional filter: ?studentId=B2012345
app.get('/api/registrations', async (req, res) => {
  try {
    const filter = req.query.studentId ? { studentId: req.query.studentId } : {};
    const registrations = await Registration.find(filter).sort({ timestamp: -1 });
    res.json({ count: registrations.length, registrations });
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'Student already registered for this course' });
    }
    res.status(500).json({ error: err.message });
  }
});

// Unregister / Drop courses for a student
app.delete('/api/unregister', async (req, res) => {
  try {
    const { studentId, courseId } = req.body || {};
    if (typeof studentId !== 'string' || studentId.trim() === '') {
      return res.status(400).json({ error: 'studentId is required and must be a non-empty string' });
    }

    const filter = { studentId: studentId.trim() };
    if (courseId !== undefined && courseId !== null && courseId !== '') {
      if (typeof courseId !== 'string') {
        return res.status(400).json({ error: 'courseId must be a string' });
      }
      filter.courseId = courseId.trim();
    }

    const regsToRemove = await Registration.find(filter);
    if (regsToRemove.length === 0) {
      return res.json({ message: 'No registrations found to delete', count: 0 });
    }

    for (const reg of regsToRemove) {
      await Course.updateOne(
        { courseId: reg.courseId, enrolled: { $gt: 0 } },
        { $inc: { enrolled: -1 } }
      );
    }

    const deleteResult = await Registration.deleteMany(filter);

    res.json({
      success: true,
      message: `Successfully unregistered ${deleteResult.deletedCount} courses`,
      count: deleteResult.deletedCount,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

async function resetAllSeedData(options = {}) {
  const start = Date.now();
  const extraCount = Math.max(0, Math.min(200, Number(options.extraTestStudents) || 0));
  const extraStudents = [];
  if (extraCount > 0) {
    const defaultHash = hashPassword(DEFAULT_PASSWORD);
    for (let i = 1; i <= extraCount; i += 1) {
      extraStudents.push({
        studentId: `529${String(i).padStart(5, '0')}`,
        passwordHash: defaultHash,
        fullName: `Test Student ${i} (STANDARD_PROGRESS)`,
        admissionYear: 2024,
        studyYears: 2,
        maxTrainingYears: 7,
        accumulatedCredits: 60,
        requiredCreditsToGraduate: 130,
        delayedSemesters: 0,
        gpa: 2.85,
        missingTranscript: false,
        transcript: [
          { subjectCode: 'CS101', status: 'PASSED', credits: 3 },
          { subjectCode: 'CS201', status: 'PASSED', credits: 3 },
        ],
        roadmap: [],
      });
    }
  }
  const allStudents = [...sampleStudents, ...extraStudents];
  await Promise.all([
    Course.deleteMany({}),
    Registration.deleteMany({}),
    TestStudent.deleteMany({}),
  ]);
  await Promise.all([
    Course.insertMany(sampleCourses),
    TestStudent.insertMany(allStudents),
    Registration.insertMany(sampleRegistrations),
  ]);
  return {
    durationMs: Date.now() - start,
    courses: sampleCourses.length,
    students: allStudents.length,
    registrations: sampleRegistrations.length,
  };
}

app.post('/api/seed', async (req, res) => {
  try {
    await Course.deleteMany({});
    await Registration.deleteMany({});
    await Course.insertMany(sampleCourses);
    await Registration.insertMany(sampleRegistrations);
    res.json({ message: 'Seeded courses successfully', count: sampleCourses.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin reset-seed (< 1000ms)
app.post('/api/admin/reset-seed', async (req, res) => {
  try {
    const summary = await resetAllSeedData({
      extraTestStudents: req.body?.extraTestStudents,
    });
    res.json({
      success: true,
      message: 'Reset seed data completed',
      ...summary,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Admin expand course slots atomically
app.patch('/api/admin/courses/:courseId/slots', async (req, res) => {
  try {
    const { courseId } = req.params;
    const { addSlots, maxSlots } = req.body || {};

    if (addSlots !== undefined) {
      const delta = Number(addSlots);
      if (!Number.isInteger(delta) || delta === 0) {
        return res.status(400).json({ error: 'addSlots must be a non-zero integer' });
      }
      const query = delta < 0
        ? { courseId, $expr: { $gte: [{ $add: ['$maxSlots', delta] }, '$enrolled'] } }
        : { courseId };
      const updated = await Course.findOneAndUpdate(
        query,
        { $inc: { maxSlots: delta } },
        { new: true }
      );
      if (!updated) {
        const exists = await Course.findOne({ courseId });
        if (!exists) return res.status(404).json({ error: 'Course not found' });
        return res.status(409).json({ error: 'Cannot reduce maxSlots below enrolled count' });
      }
      return res.json({ success: true, course: updated });
    }

    if (maxSlots !== undefined) {
      const targetMax = Number(maxSlots);
      if (!Number.isInteger(targetMax) || targetMax < 1) {
        return res.status(400).json({ error: 'maxSlots must be a positive integer' });
      }
      const updated = await Course.findOneAndUpdate(
        { courseId, enrolled: { $lte: targetMax } },
        { $set: { maxSlots: targetMax } },
        { new: true }
      );
      if (!updated) {
        const exists = await Course.findOne({ courseId });
        if (!exists) return res.status(404).json({ error: 'Course not found' });
        return res.status(409).json({ error: 'Cannot set maxSlots below enrolled count' });
      }
      return res.json({ success: true, course: updated });
    }

    return res.status(400).json({ error: 'Either addSlots or maxSlots is required' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Student academic profile for Context Engine
app.get('/api/students/:studentId/profile', async (req, res) => {
  try {
    const { studentId } = req.params;
    const student = await TestStudent.findOne({ studentId: String(studentId).trim() }, { __v: 0, passwordHash: 0 }).lean();
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const regs = await Registration.find({ studentId: student.studentId }).lean();
    const courseIds = regs.map((r) => r.courseId);
    const enrolledCourseDocs = courseIds.length > 0
      ? await Course.find({ courseId: { $in: courseIds } }, { __v: 0 }).lean()
      : [];

    const enrolledCourses = enrolledCourseDocs.map((c) => ({
      courseId: c.courseId,
      subjectCode: c.subjectCode,
      courseName: c.courseName,
      credits: c.credits,
      examSlot: c.examSlot || null,
      schedule: {
        dayOfWeek: c.dayOfWeek,
        startPeriod: Math.min(...(c.periods || [1])),
        endPeriod: Math.max(...(c.periods || [3])),
        weeks: c.studyWeeks || [],
        campus: c.campus || 'TAN_PHONG',
        room: c.room || '',
      },
    }));

    return res.json({
      studentId: student.studentId,
      fullName: student.fullName,
      profileMetrics: {
        admissionYear: student.admissionYear,
        studyYears: student.studyYears,
        maxTrainingYears: student.maxTrainingYears,
        remainingMaxYears: Math.max(0, student.maxTrainingYears - student.studyYears),
        accumulatedCredits: student.accumulatedCredits,
        requiredCreditsToGraduate: student.requiredCreditsToGraduate,
        remainingCreditsToGraduate: Math.max(0, student.requiredCreditsToGraduate - student.accumulatedCredits),
        delayedSemesters: student.delayedSemesters,
        gpa: student.gpa,
      },
      missingTranscript: Boolean(student.missingTranscript),
      transcript: student.missingTranscript ? null : (student.transcript || []),
      roadmap: student.missingTranscript ? null : (student.roadmap || []),
      enrolledCourses,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Populate testStudentSchema table with Persona test accounts
app.post('/api/seedtestStudents', async (req, res) => {
  try {
    await TestStudent.deleteMany({});
    await TestStudent.insertMany(sampleStudents);

    res.status(201).json({
      message: 'Populated testStudentSchema table with Persona test accounts successfully',
      count: sampleStudents.length,
      accounts: sampleStudents.map((acc) => ({
        studentId: acc.studentId,
        plainPassword: DEFAULT_PASSWORD,
        passwordHash: acc.passwordHash,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all test students
app.get('/api/test-students', async (req, res) => {
  try {
    const students = await TestStudent.find({}, { __v: 0 });
    res.json(students);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Login endpoint: validate credentials against testStudentSchema
app.post('/api/login', async (req, res) => {
  try {
    const { studentId, password } = req.body;
    if (!studentId || !password) {
      return res.status(400).json({ success: false, error: 'MSSV và mật khẩu không được để trống' });
    }

    // Auto-seed default test accounts if collection is currently empty
    const studentCount = await TestStudent.countDocuments();
    if (studentCount === 0) {
      await TestStudent.insertMany(sampleStudents);
    }

    const passwordHash = hashPassword(password);

    const student = await TestStudent.findOne({ studentId: String(studentId).trim() });
    if (!student || student.passwordHash !== passwordHash) {
      return res.status(401).json({
        success: false,
        error: 'MSSV hoặc mật khẩu không chính xác',
      });
    }

    res.json({
      success: true,
      message: 'Đăng nhập thành công',
      studentId: student.studentId,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Tests registration and outputs responses sequentially
app.post('/api/test-register', async (req, res) => {
  try {
    await Registration.deleteMany({}); // Clear previous test data

    const sampleRegs = [
      { studentId: 'SV20210001', courseId: 'CS101' },
      { studentId: 'SV20220055', courseId: 'CS201' },
      { studentId: 'SV20230199', courseId: 'CS501' },
      { studentId: '', courseId: 'CS101' },
      { studentId: null, courseId: 'CS201' },
      { studentId: '   ', courseId: 'CS301' },
      { courseId: 'CS401' },
      { studentId: 'SV20210002', courseId: '' },
      { studentId: 'SV20210002', courseId: null },
      { studentId: 'SV20210002', courseId: '   ' },
      { studentId: 'SV20200888' },
      { studentId: '', courseId: '' },
      { studentId: 'SV20210001', courseId: 'INVALID999' }
    ];

    // Set headers for streaming chunked data
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Transfer-Encoding', 'chunked');

    const baseUrl = `${req.protocol}://${req.get('host')}`;

    // Iterate through the array and send actual HTTP POST requests
    for (const regData of sampleRegs) {
      let resultChunk;
      try {
        const response = await fetch(`${baseUrl}/api/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(regData)
        });

        const responseData = await response.json();

        resultChunk = {
          payload: regData,
          status: response.status,
          success: response.ok,
          response: responseData
        };
      } catch (fetchErr) {
        resultChunk = {
          payload: regData,
          success: false,
          error: fetchErr.message
        };
      }

      // Log to the server console
      console.log(`[TEST-REGISTER] Processed: ${JSON.stringify(resultChunk)}`);

      // Write immediately to the client connection
      res.write(JSON.stringify(resultChunk) + '\n');
    }

    // Close the connection when the loop is done
    res.end();

  } catch (err) {
    // If the headers were already sent, we can't use res.status()
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    } else {
      res.end(JSON.stringify({ error: err.message }) + '\n');
    }
  }
});

// ============================================
// Start server
mongoose
  .connect(MONGO_URI)
  .then(async () => {
    console.log('📦 Connected to MongoDB');
    await Promise.all([
      Registration.syncIndexes(),
      Course.syncIndexes(),
      TestStudent.syncIndexes(),
    ]);
    for (const c of sampleCourses) {
      const { enrolled, ...meta } = c;
      await Course.updateOne(
        { courseId: c.courseId },
        { $set: meta, $setOnInsert: { enrolled: enrolled || 0 } },
        { upsert: true }
      );
    }
    const existingStudents = await TestStudent.countDocuments();
    if (existingStudents === 0) {
      await TestStudent.insertMany(sampleStudents);
      for (const reg of sampleRegistrations) {
        await Registration.updateOne(
          { studentId: reg.studentId, courseId: reg.courseId },
          { $setOnInsert: reg },
          { upsert: true }
        );
      }
    }
    app.listen(PORT, () => {
      console.log(`🎯 Mock Backend running on port ${PORT}`);
    });
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err.message);
    process.exit(1);
  });
