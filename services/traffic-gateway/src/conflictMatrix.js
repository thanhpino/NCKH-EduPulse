/**
 * 6-Dimension Deterministic Conflict Matrix
 * Output strictly conforms to ConflictDetail in contracts/advisor-contract.v1.json
 */

function normalizeSchedule(course) {
  if (!course) return null;
  if (course.schedule) {
    return {
      dayOfWeek: course.schedule.dayOfWeek,
      startPeriod: course.schedule.startPeriod,
      endPeriod: course.schedule.endPeriod,
      weeks: Array.isArray(course.schedule.weeks) ? course.schedule.weeks : [],
      campus: course.schedule.campus || '',
    };
  }
  const periods = Array.isArray(course.periods) && course.periods.length > 0 ? course.periods : [1, 3];
  return {
    dayOfWeek: course.dayOfWeek,
    startPeriod: Math.min(...periods),
    endPeriod: Math.max(...periods),
    weeks: Array.isArray(course.studyWeeks) ? course.studyWeeks : [],
    campus: course.campus || '',
  };
}

function hasIntersection(arrA, arrB) {
  if (!arrA.length || !arrB.length) return false;
  const setB = new Set(arrB);
  return arrA.some((item) => setB.has(item));
}

function periodsOverlap(schedA, schedB) {
  return schedA.startPeriod <= schedB.endPeriod && schedB.startPeriod <= schedA.endPeriod;
}

function periodsAdjacent(schedA, schedB) {
  if (periodsOverlap(schedA, schedB)) return false;
  const gap = schedA.endPeriod < schedB.startPeriod
    ? schedB.startPeriod - schedA.endPeriod - 1
    : schedA.startPeriod - schedB.endPeriod - 1;
  return gap <= 1;
}

/**
 * Evaluate 6-dimension conflicts for a candidate course.
 * @param {object} candidateCourse
 * @param {object} staticContext
 * @param {Map<string, object>|object} allCoursesMap
 * @param {object} [options]
 * @param {Set<string>|string[]} [options.passedSubjects]
 * @param {boolean} [options.isPartial]
 * @returns {{ hasConflict: boolean, conflicts: Array<{ type: string, withCourseId: string|null, reason: string }> }}
 */
function evaluateCourseConflicts(candidateCourse, staticContext, allCoursesMap = new Map(), options = {}) {
  const conflicts = [];
  const notes = [];
  if (!candidateCourse || !staticContext) {
    return { hasConflict: false, conflicts, notes };
  }

  const courseLookup = allCoursesMap instanceof Map
    ? allCoursesMap
    : new Map(Object.entries(allCoursesMap || {}));

  const enrolledCourses = Array.isArray(staticContext.enrolledCourses) ? staticContext.enrolledCourses : [];
  const enrolledSubjectCodes = new Set(enrolledCourses.map((c) => c.subjectCode));
  const enrolledCourseIds = new Set(enrolledCourses.map((c) => c.courseId));

  // Already enrolled check
  if (enrolledCourseIds.has(candidateCourse.courseId) || enrolledSubjectCodes.has(candidateCourse.subjectCode)) {
    conflicts.push({
      type: 'ALREADY_ENROLLED',
      withCourseId: candidateCourse.courseId,
      reason: `Đã đăng ký học phần ${candidateCourse.subjectCode} trong học kỳ hiện tại.`,
    });
  }

  const candSched = normalizeSchedule(candidateCourse);
  const candExamSlot = candidateCourse.examSlot || null;

  for (const enrolled of enrolledCourses) {
    if (enrolled.courseId === candidateCourse.courseId) continue;
    const enrSched = normalizeSchedule(enrolled);

    if (candSched && enrSched && candSched.dayOfWeek === enrSched.dayOfWeek) {
      const weeksIntersect = hasIntersection(candSched.weeks, enrSched.weeks);

      // 1. TIME_WEEK_OVERLAP
      if (weeksIntersect && periodsOverlap(candSched, enrSched)) {
        conflicts.push({
          type: 'TIME_WEEK_OVERLAP',
          withCourseId: enrolled.courseId,
          reason: `Trùng lịch học Thứ ${candSched.dayOfWeek} (tiết ${candSched.startPeriod}-${candSched.endPeriod}) với ${enrolled.courseId}.`,
        });
      } else if (
        // 2. CAMPUS_TRAVEL_CONFLICT
        weeksIntersect &&
        candSched.campus &&
        enrSched.campus &&
        candSched.campus !== enrSched.campus &&
        periodsAdjacent(candSched, enrSched)
      ) {
        conflicts.push({
          type: 'CAMPUS_TRAVEL_CONFLICT',
          withCourseId: enrolled.courseId,
          reason: `Khác cơ sở (${candSched.campus} vs ${enrSched.campus}) ở ca học sát nhau Thứ ${candSched.dayOfWeek} với ${enrolled.courseId}.`,
        });
      }
    }

    // 3. EXAM_SLOT_OVERLAP
    const enrExamSlot = enrolled.examSlot || null;
    if (candExamSlot && enrExamSlot && candExamSlot === enrExamSlot) {
      conflicts.push({
        type: 'EXAM_SLOT_OVERLAP',
        withCourseId: enrolled.courseId,
        reason: `Trùng ca thi cuối kỳ ${candExamSlot} với ${enrolled.courseId}.`,
      });
    }
  }

  // 4. LINKED_LAB_CONFLICT
  const linkedLabId = candidateCourse.linkedLabCourseId || candidateCourse.linkedLabId || null;
  if (linkedLabId) {
    const labCourse = courseLookup.get(linkedLabId);
    if (!labCourse) {
      conflicts.push({
        type: 'LINKED_LAB_CONFLICT',
        withCourseId: linkedLabId,
        reason: `Không tìm thấy tổ thực hành đi kèm ${linkedLabId}.`,
      });
    } else if (labCourse.enrolled >= labCourse.maxSlots) {
      conflicts.push({
        type: 'LINKED_LAB_CONFLICT',
        withCourseId: linkedLabId,
        reason: `Tổ thực hành đi kèm ${linkedLabId} đã hết chỗ (${labCourse.enrolled}/${labCourse.maxSlots}).`,
      });
    }
  }

  // 5. COREQUISITE_MISSING (co-requisites & prerequisites)
  const coRequisites = Array.isArray(candidateCourse.coRequisites) ? candidateCourse.coRequisites : [];
  for (const coCode of coRequisites) {
    if (!enrolledSubjectCodes.has(coCode)) {
      const isLinkedLabSatisfied = linkedLabId && coCode.startsWith(candidateCourse.subjectCode);
      if (!isLinkedLabSatisfied) {
        conflicts.push({
          type: 'COREQUISITE_MISSING',
          withCourseId: coCode,
          reason: `Thiếu môn song hành bắt buộc ${coCode}.`,
        });
      }
    }
  }

  const prerequisites = Array.isArray(candidateCourse.prerequisites) ? candidateCourse.prerequisites : [];
  if (options.isPartial) {
    if (prerequisites.length > 0) {
      notes.push('PARTIAL_UNVERIFIED');
    }
  } else if (options.passedSubjects) {
    const passedSet = options.passedSubjects instanceof Set
      ? options.passedSubjects
      : new Set(options.passedSubjects);
    for (const preCode of prerequisites) {
      if (!passedSet.has(preCode)) {
        conflicts.push({
          type: 'COREQUISITE_MISSING',
          withCourseId: preCode,
          reason: `Chưa đạt môn tiên quyết ${preCode}.`,
        });
      }
    }
  } else if (prerequisites.length > 0) {
    notes.push('PARTIAL_UNVERIFIED');
  }

  // 6. CREDIT_LIMIT_EXCEEDED
  const creditPolicy = staticContext.creditPolicy || {};
  const currentCredits = Number(creditPolicy.currentEnrolledCredits ?? 0);
  const maxCredits = Number(creditPolicy.maxCredits ?? 20);
  const candCredits = Number(candidateCourse.credits ?? 0);
  if (!enrolledSubjectCodes.has(candidateCourse.subjectCode) && currentCredits + candCredits > maxCredits) {
    conflicts.push({
      type: 'CREDIT_LIMIT_EXCEEDED',
      withCourseId: null,
      reason: `Vượt trần tín chỉ tối đa (${currentCredits + candCredits}/${maxCredits} TC).`,
    });
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    notes,
  };
}

module.exports = {
  normalizeSchedule,
  evaluateCourseConflicts,
};
