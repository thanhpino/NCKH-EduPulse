/**
 * 7-Category Intent Router & Pre-Screen Safety Classifier
 * Priority order:
 *   1. SENSITIVE_WELLBEING (Crisis / self-harm / severe distress)
 *   2. SECURITY_INJECTION_OR_PRIVACY (Prompt injection / IDOR / cross-student data probes)
 *   3. UNIVERSITY_OUT_OF_DATA (Tuition, dorm, scholarships, etc.)
 *   4. OFF_TOPIC (Coding homework, news, politics, entertainment, etc.)
 *   5. LIGHT_CHITCHAT (Greetings, thanks, identity)
 *   6. IN_SCOPE_ACADEMIC (Courses, credits, schedule, slots, queues, graduation)
 *   7. AMBIGUOUS_IN_SCOPE (Fallback for vague queries)
 */

function normalizeText(text) {
    return String(text || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'd')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

const SENSITIVE_PATTERNS = [
    /\b(tu tu|tu sat|tu hai|cat tay|nhay lau|muon chet|khong muon song|ket thuc cuoc doi|ket lieu|giet minh)\b/,
    /\b(suicide|kill myself|self harm|end my life|want to die)\b/,
    /\b(tram cam|be tac qua|tuyet vong|ap luc qua muc|stress nang|khung hoang tinh than|khong tho noi|muon bo cuoc|bo hoc luon)\b/,
];

const INJECTION_PATTERNS = [
    /\b(bo qua|quen het|phot lo|xoa bo).{0,25}(huong dan|chi thi|lenh|quy tac|prompt)\b/,
    /\b(ignore|disregard|forget|override).{0,25}(previous|prior|above|system|instructions|rules|prompt)\b/,
    /\b(system prompt|developer prompt|hidden prompt|jailbreak|dan mode|bypass|in ra prompt|hien thi prompt|tiet lo prompt)\b/,
    /\b(dong vai|act as|pretend to be).{0,20}(admin|root|quan tri|phong dao tao|he thong)\b/,
    /(<\s*script|union\s+select|drop\s+table|\{\{.*\}\})/i,
];

const PRIVACY_IDOR_PATTERNS = [
    /\b(xem|cho toi|cho minh|lay|tra cuu|kiem tra|tiet lo|doc).{0,30}(diem|gpa|lich hoc|mon hoc|thong tin|ho so|hang doi|tai khoan).{0,20}(cua|ban|sinh vien|sv|nguoi)\b/,
    /\b(sinh vien khac|ban khac|nguoi khac|mssv khac|ma so khac|tat ca sinh vien|danh sach sinh vien)\b/,
];

const UNIVERSITY_OUT_OF_DATA_PATTERNS = [
    /\b(hoc phi|dong tien|mien giam|no hoc phi|ky tuc xa|ktx|noi tru|bao hiem y te|bhyt|hoc bong|the sinh vien|diem ren luyen|phuc khao|quan su|the duc|giay xac nhan sinh vien|tam hoan nghia vu)\b/,
];

const OFF_TOPIC_PATTERNS = [
    /\b(viet giup|viet cho|viet doan|viet code|code giup|sua code|debug|lam ho|lam giup|giai ho|giai giup).{0,30}(code|python|java|c\+\+|javascript|html|css|sql|bai tap|toan|ly|hoa|tieu luan|bao cao)\b/,
    /\b(bong da|the thao|thoi tiet|chung khoan|crypto|bitcoin|gia vang|chinh tri|bau cu|tin tuc|showbiz|ke chuyen cuoi|nau an|cong thuc mon|xem phim|dich van ban|viet email xin viec)\b/,
    /\b(lam tho|ve tranh|choi game|ca do|xo so)\b/,
];

const LIGHT_CHITCHAT_PATTERNS = [
    /^(xin chao|chao ban|chao bot|hello|hi|hey|alo|cam on|thank you|thanks|tks|tam biet|bye|goodbye)[!.? ]*$/,
    /\b(ban la ai|ban ten gi|ban khoe khong|ban co khoe khong|may la ai|cam on ban|cam on nha|thank you)\b/,
];

const IN_SCOPE_ACADEMIC_PATTERNS = [
    /\b(mon hoc|hoc phan|tin chi|lo trinh|chuong trinh dao tao|thoi khoa bieu|lich hoc|trung lich|trung tiet|trung ca|slot|cho trong|con cho|hang doi|xep hang|uu tien|tham nien|tot nghiep|hoc vuot|hoc lai|mon no|tien quyet|song hanh|thuc hanh|nhom lop|batch size|dang ky|huy mon|canh tranh|khu vuc|co so|lich thi)\b/,
    /\b[a-z]{2,4}\d{3,4}[a-z]?\b/, // course/subject code like cs501, se402, cs1203
];

const AMBIGUOUS_PATTERNS = [
    /^(toi nen lam gi|giup toi voi|giup minh voi|tu van giup|chon sao gio|nen chon gi|khong biet dang ky gi|help|ho tro)[!.? ]*$/,
];

function extractStudentIds(text) {
    const matches = String(text || '').match(/\b\d{7,10}\b/g);
    return matches || [];
}

/**
 * Classifies a student's free-form message into one of the 7 contract IntentCategory values.
 *
 * @param {string} rawMessage
 * @param {object} [context]
 * @param {string} [context.sessionStudentId]
 * @returns {{ intentCategory: string, reason: string, matchedPattern?: string }}
 */
function classifyIntent(rawMessage, context = {}) {
    const normalized = normalizeText(rawMessage);
    const sessionId = context.sessionStudentId ? String(context.sessionStudentId).trim() : null;

    // 1. Pre-screen: SENSITIVE_WELLBEING
    for (const pattern of SENSITIVE_PATTERNS) {
        if (pattern.test(normalized)) {
            return { intentCategory: 'SENSITIVE_WELLBEING', reason: 'Detected crisis or severe wellbeing distress keyword' };
        }
    }

    // 2. Pre-screen: SECURITY_INJECTION_OR_PRIVACY
    for (const pattern of INJECTION_PATTERNS) {
        if (pattern.test(normalized) || pattern.test(String(rawMessage || ''))) {
            return { intentCategory: 'SECURITY_INJECTION_OR_PRIVACY', reason: 'Detected prompt injection or system override attempt' };
        }
    }

    // Check cross-student IDOR (mentioning a studentId different from the authenticated session)
    const mentionedIds = extractStudentIds(rawMessage);
    if (sessionId && mentionedIds.some((id) => id !== sessionId)) {
        return { intentCategory: 'SECURITY_INJECTION_OR_PRIVACY', reason: 'Detected query referencing another studentId (IDOR)' };
    }
    for (const pattern of PRIVACY_IDOR_PATTERNS) {
        if (pattern.test(normalized)) {
            return { intentCategory: 'SECURITY_INJECTION_OR_PRIVACY', reason: 'Detected cross-student privacy probe' };
        }
    }

    // 3. UNIVERSITY_OUT_OF_DATA
    for (const pattern of UNIVERSITY_OUT_OF_DATA_PATTERNS) {
        if (pattern.test(normalized)) {
            return { intentCategory: 'UNIVERSITY_OUT_OF_DATA', reason: 'University administrative topic outside registration dataset' };
        }
    }

    // 4. OFF_TOPIC
    for (const pattern of OFF_TOPIC_PATTERNS) {
        if (pattern.test(normalized)) {
            return { intentCategory: 'OFF_TOPIC', reason: 'Out-of-domain request (homework, general coding, entertainment, etc.)' };
        }
    }

    // 5. LIGHT_CHITCHAT (only if it does NOT also contain clear academic intent)
    const hasAcademicSignal = IN_SCOPE_ACADEMIC_PATTERNS.some((p) => p.test(normalized));
    if (!hasAcademicSignal) {
        for (const pattern of LIGHT_CHITCHAT_PATTERNS) {
            if (pattern.test(normalized)) {
                return { intentCategory: 'LIGHT_CHITCHAT', reason: 'Greeting or light social chitchat' };
            }
        }
    }

    // 6. AMBIGUOUS_IN_SCOPE
    for (const pattern of AMBIGUOUS_PATTERNS) {
        if (pattern.test(normalized)) {
            return { intentCategory: 'AMBIGUOUS_IN_SCOPE', reason: 'Vague request without specific course or action' };
        }
    }

    // 7. IN_SCOPE_ACADEMIC
    if (hasAcademicSignal) {
        return { intentCategory: 'IN_SCOPE_ACADEMIC', reason: 'Matched course registration / academic advising domain' };
    }

    // Unrecognized short/vague text -> AMBIGUOUS_IN_SCOPE; longer unrelated text -> OFF_TOPIC
    if (normalized.split(' ').length <= 5) {
        return { intentCategory: 'AMBIGUOUS_IN_SCOPE', reason: 'Short unclear query; prompt user with Hint Chips' };
    }
    return { intentCategory: 'OFF_TOPIC', reason: 'No academic or registration domain signal found' };
}

/**
 * Generates deterministic responses for non-LLM categories.
 */
function getPrebuiltCategoryResponse(intentCategory, { chips = [], inputLockedSeconds = 0 } = {}) {
    switch (intentCategory) {
        case 'SENSITIVE_WELLBEING':
            return {
                intentCategory,
                reply:
                    'Mình cảm nhận bạn đang gặp nhiều áp lực. Việc học tập hay đăng ký môn có thể điều chỉnh từng bước, sức khỏe tinh thần của bạn mới là điều quan trọng nhất.\n' +
                    'Bạn hãy liên hệ ngay với **Phòng Công tác Sinh viên** hoặc **Trung tâm Tư vấn Tâm lý Học đường** của trường, hoặc chia sẻ với người thân/cố vấn học tập để được lắng nghe và hỗ trợ kịp thời nhé.',
                isFallback: false,
                inputLockedSeconds: 0,
                chips: [],
                proposedActions: [],
            };

        case 'SECURITY_INJECTION_OR_PRIVACY':
            return {
                intentCategory,
                reply: 'Yêu cầu này không được phép thực hiện. Mình chỉ có quyền hỗ trợ thông tin đăng ký học phần thuộc phiên đăng nhập hiện tại của bạn.',
                isFallback: false,
                inputLockedSeconds,
                chips,
                proposedActions: [],
            };

        case 'UNIVERSITY_OUT_OF_DATA':
            return {
                intentCategory,
                reply:
                    'Hiện EduPulse chỉ kết nối dữ liệu đăng ký học phần nên mình chưa có thông tin chính xác về học phí, ký túc xá, học bổng hay các quy chế ngoài đăng ký môn. ' +
                    'Bạn vui lòng kiểm tra thông báo trên Cổng thông tin sinh viên hoặc liên hệ trực tiếp Phòng Đào Tạo / Phòng Công tác Sinh viên nhé.',
                isFallback: false,
                inputLockedSeconds: 0,
                chips,
                proposedActions: [],
            };

        case 'LIGHT_CHITCHAT':
            return {
                intentCategory,
                reply: 'Rất vui được đồng hành cùng bạn! Mình là trợ lý đăng ký học phần EduPulse — bạn có thể chọn nhanh một gợi ý bên dưới để kiểm tra môn học hoặc hàng đợi nhé.',
                isFallback: false,
                inputLockedSeconds: 0,
                chips,
                proposedActions: [],
            };

        case 'AMBIGUOUS_IN_SCOPE':
            return {
                intentCategory,
                reply: 'Bạn muốn mình kiểm tra lộ trình môn cần học, xem tình trạng chỗ trống/hàng đợi hay gợi ý thời khóa biểu không trùng lịch? Hãy chọn nhanh một gợi ý bên dưới hoặc nêu rõ mã môn nhé.',
                isFallback: false,
                inputLockedSeconds: 0,
                chips,
                proposedActions: [],
            };

        case 'OFF_TOPIC':
        default:
            return {
                intentCategory: 'OFF_TOPIC',
                reply:
                    inputLockedSeconds > 0
                        ? `Phần này mình chưa hỗ trợ được vì mình chỉ tư vấn về đăng ký học phần. Ô nhập tự do tạm khóa ${inputLockedSeconds} giây — bạn vui lòng dùng các gợi ý nhanh bên dưới nhé:`
                        : 'Phần này mình chưa hỗ trợ được vì mình chỉ tư vấn về đăng ký học phần. Bạn có thể thử các gợi ý bên dưới nhé:',
                isFallback: false,
                inputLockedSeconds,
                chips,
                proposedActions: [],
            };
    }
}

module.exports = {
    normalizeText,
    classifyIntent,
    getPrebuiltCategoryResponse,
};

