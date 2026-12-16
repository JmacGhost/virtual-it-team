// vit-drive for macOS: the Virtual IT Team remote support helper's hands on a Mac. Same commands and
// checks as the Windows and Linux version (../src): the helper script calls it during a remote session,
// only after the person has allowed IT support to control their mouse and keyboard.
//
//   vit-drive do '<json>' [--state <dir>] [--confirmed]
//                                one click, key, typed text, scroll or drag; prints a JSON result
//   vit-drive permissions         asks macOS for Accessibility, Input Monitoring and Screen Recording; says what is allowed
//   vit-drive check               says what is allowed, without asking
//   vit-drive screenshot <out.jpg> [max px]   the main display as a JPEG; prints {"w":..,"h":..}
//   vit-drive watch <state dir>   notes when the person uses their own mouse or keyboard, and Esc twice
//   vit-drive version
//
// Ported in large part from Freefall's Mac app (github.com/walidboulanouar/freefall, MIT licence, see
// ../THIRD-PARTY-NOTICES.md): tagged CGEvents (EventPoster.swift), the keyboard layout table
// (KeyboardLayout.swift, Keys.swift), the listen-only input tap (InputTap.swift), the takeover rules
// (Safety.swift) and the risky-word gate. Needs Accessibility (to post events and read elements) and,
// for the watcher, Input Monitoring: both are asked for IT Support Helper, the signed app it ships in.
// Build: swiftc -O -o vit-drive vit-drive.swift (device-helper/mac-app/build.sh does this and signs it).
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

let eventTag: Int64 = 0x4652_4545 // "FREE", Freefall's tag: the watcher ignores events that carry it

// MARK: - the gate (same lists as ../src/gate.rs; tests/remote-drive.test.mjs checks they match)

// RISKY-WORDS-START
let riskyWords: [String] = [
    "send", "sends", "sending", "sent", "submit", "submits", "submitting", "submission", "submissions", "reply",
    "replies", "replying", "forward", "forwards", "forwarding", "publish", "publishes", "publishing", "post", "posts",
    "posting", "tweet", "tweets", "tweeting", "delete", "deletes", "deleting", "deletion", "deletions", "remove",
    "removes", "removing", "removal", "erase", "erases", "erasing", "erasure", "trash", "trashes", "trashing",
    "empty trash", "empty the trash", "emptying trash", "emptying the trash", "permanently", "uninstall",
    "uninstalls", "uninstalling", "format", "rm -rf", "drop table", "buy", "buys", "buying", "purchase", "purchases",
    "purchasing", "pay", "pays", "paying", "payment", "payments", "checkout", "place order", "place an order",
    "place the order", "place your order", "places order", "placing order", "place orders", "order now", "transfer",
    "transfers", "transferring", "wire", "wires", "password", "passwords", "passcode", "passcodes", "passphrase",
    "passphrases", "credential", "credentials", "api key", "api keys", "secret key", "secret keys", "private key",
    "private keys", "unsubscribe", "unsubscribes", "unsubscribing", "sign in", "signs in", "signing in", "signin",
    "log in", "logs in", "logging in", "login", "logins", "resend", "resends", "resending", "install", "installs",
    "installing", "reinstall", "restart", "restarts", "reboot", "shut down", "shutdown", "log out", "logout",
    "sign out", "signout", "reset", "factory reset", "erase all", "wipe", "envía", "enviar", "envia", "manda",
    "mandar", "borra", "borrar", "elimina", "eliminar", "compra", "comprar", "paga", "pagar", "publica", "publicar",
    "transfiere", "transferir", "suprimir", "pago", "contraseña", "iniciar sesión", "darse de baja", "darme de baja",
    "cancelar suscripción", "cancelar la suscripción", "realizar pedido", "enviando", "envío", "envíos", "eliminando",
    "eliminación", "borrando", "pagando", "pagos", "comprando", "contraseñas", "suprime", "suprimiendo", "envoie",
    "envoyer", "supprime", "supprimer", "efface", "effacer", "achète", "acheter", "paie", "paye", "payer", "publie",
    "publier", "transfère", "transférer", "virement", "soumettre", "retirer", "paiement", "mot de passe",
    "se connecter", "connexion", "se désabonner", "désabonner", "se désinscrire", "désinscrire", "commander",
    "valider la commande", "envoyez", "envoyant", "envoi", "supprimez", "supprimant", "suppression", "payez",
    "payant", "paiements", "achetez", "achat", "effacez", "publiez", "soumettez", "mots de passe", "connectez vous",
    "désabonnez vous", "sende", "senden", "schick", "schicke", "schicken", "lösche", "löschen", "kaufe", "kaufen",
    "bezahle", "bezahlen", "zahle", "zahlen", "veröffentliche", "veröffentlichen", "überweise", "überweisen",
    "absenden", "abschicken", "einreichen", "entfernen", "zahlung", "passwort", "kennwort", "anmelden", "einloggen",
    "abbestellen", "bestellen", "zahlungspflichtig bestellen", "sendet", "versenden", "versende", "verschicken",
    "löscht", "löschung", "kauft", "kauf", "bezahlung", "zahlungen", "passwörter", "kennwörter", "entferne",
    "anmeldung", "envie", "apague", "apagar", "exclua", "excluir", "compre", "pague", "publique", "transfira",
    "senha", "pagamento", "finalizar compra", "cancelar inscrição", "envio", "excluindo", "exclusão", "apagando",
    "pagamentos", "senhas", "remover", "removendo", "отправь", "отправить", "удали", "удалить", "купи", "купить",
    "оплати", "оплатить", "опубликуй", "опубликовать", "переведи", "перевести", "отправка", "удаление", "стереть",
    "оплата", "пароль", "войти", "вход", "отписаться", "заказать", "оформить заказ", "отправки", "отправляю",
    "отправлять", "отправляет", "отправьте", "удаления", "удаляю", "удалять", "удаляет", "удалите", "оплаты",
    "оплачиваю", "оплатите", "покупка", "покупки", "купите", "пароли", "пароля", "паролем", "войдите", "отпишитесь",
    "отписка",
]
let riskyPlain: [String] = [
    "أرسل", "ارسل", "احذف", "امسح", "اشتر", "ادفع", "انشر", "حذف", "إرسال", "ارسال", "دفع", "شراء", "نشر", "إزالة",
    "ازالة", "حوالة", "تحويل الأموال", "تحويل الاموال", "تحويل المبلغ", "تحويل مالي", "كلمة المرور", "كلمات المرور",
    "كلمة السر", "تسجيل الدخول", "إلغاء الاشتراك", "الغاء الاشتراك", "يرسل", "ترسل", "भेज", "हटा", "मिटा", "डिलीट",
    "खरीद", "भुगतान", "सबमिट", "जमा करें", "पासवर्ड", "लॉग इन", "लॉगिन", "साइन इन", "सदस्यता रद्द", "अनसब्सक्राइब",
    "ऑर्डर करें", "发送", "删除", "购买", "付款", "支付", "发布", "转账", "提交", "登录", "登入", "密码", "退订", "取消订阅", "下单", "移除", "清空回收站",
    "清空废纸篓", "發送", "刪除", "購買", "轉帳", "密碼", "取消訂閱", "送信", "送って", "削除", "購入", "支払", "投稿", "送金", "提出", "ログイン", "サインイン",
    "パスワード", "配信停止", "購読解除", "登録解除", "注文する", "注文を確定", "注文確定", "消去", "보내", "전송", "삭제", "구매", "결제", "게시", "송금", "제출",
    "로그인", "비밀번호", "구독 취소", "구독취소", "수신 거부", "수신거부", "주문하", "주문 확정", "지우기", "제거", "탈퇴", "보냈", "보낼", "삭제하", "구입", "송신",
]
let backsOutNames: [String] = [
    "cancel", "no", "not now", "close", "back", "dismiss", "never mind", "cancelar", "cerrar", "annuler", "fermer",
    "non", "abbrechen", "schließen", "nein", "fechar", "não", "отмена", "отменить", "закрыть", "нет", "إلغاء",
    "الغاء", "إغلاق", "اغلاق", "لا", "रद्द करें", "रद्द", "बंद करें", "नहीं", "取消", "关闭", "關閉", "否", "キャンセル", "閉じる",
    "いいえ", "취소", "닫기", "아니요", "아니오",
]
let passwordWords: [String] = [
    "password", "passcode", "passphrase", "pin", "pin code", "contraseña", "mot de passe", "passwort", "kennwort",
    "senha", "пароль", "密码", "密碼", "パスワード", "비밀번호",
]
// RISKY-WORDS-END

func words(_ text: String) -> [String] {
    text.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
}

func hasPhrase(_ ws: [String], _ phrase: String) -> Bool {
    let p = words(phrase)
    guard !p.isEmpty, ws.count >= p.count else { return false }
    for i in 0...(ws.count - p.count) where Array(ws[i..<(i + p.count)]) == p { return true }
    return false
}

func risky(_ text: String) -> Bool {
    let ws = words(text)
    if riskyWords.contains(where: { hasPhrase(ws, $0) }) { return true }
    let lower = text.lowercased()
    if riskyPlain.contains(where: { lower.contains($0) }) { return true }
    for (i, w) in ws.enumerated() where ["cancel", "cancels", "canceling", "cancelling"].contains(w) {
        if ws[(i + 1)...].prefix(3).contains(where: { ["subscription", "subscriptions", "membership", "plan", "account", "order", "orders"].contains($0) }) { return true }
    }
    return false
}

func backsOut(_ name: String) -> Bool {
    var n = name.trimmingCharacters(in: .whitespaces).lowercased()
    while n.hasSuffix(".") || n.hasSuffix("…") { n.removeLast() }
    n = n.trimmingCharacters(in: .whitespaces)
    return backsOutNames.contains(n) || n.hasPrefix("don't") || n.hasPrefix("don’t") || n.hasPrefix("dont ") || n.hasPrefix("keep ")
}

func passwordHint(_ text: String) -> Bool {
    let ws = words(text), lower = text.lowercased()
    if passwordWords.contains(where: { hasPhrase(ws, $0) || (!$0.allSatisfy(\.isASCII) && lower.contains($0)) }) { return true }
    return !text.isEmpty && text.allSatisfy { "•●*∙⏺".contains($0) }
}

func short(_ s: String) -> String {
    let t = s.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    return t.count > 60 ? String(t.prefix(60)) + "…" : t
}

func clickReason(_ name: String, _ context: String) -> String? {
    let n = name.trimmingCharacters(in: .whitespaces)
    if !n.isEmpty && backsOut(n) { return nil }
    if !n.isEmpty && risky(n) { return "click \"\(short(n))\"" }
    if !context.trimmingCharacters(in: .whitespaces).isEmpty && risky(context) {
        return "click \(n.isEmpty ? "a button" : "\"\(short(n))\"") in \"\(short(context))\""
    }
    return nil
}

func canon(_ k: String) -> String {
    let k = k.trimmingCharacters(in: .whitespaces).lowercased()
    let map = ["ctrl": "control", "leftcontrol": "control", "alt": "option", "opt": "option", "leftoption": "option",
               "enter": "return", "win": "cmd", "super": "cmd", "meta": "cmd", "command": "cmd", "windows": "cmd",
               "esc": "escape", "backspace": "delete", "del": "forwarddelete"]
    return map[k] ?? k
}

func comboReason(_ keys: [String]) -> String? {
    let set = Set(keys.map(canon)), label = keys.joined(separator: "+")
    let is_ = { (want: [String]) in Set(want) == set }
    if [["cmd", "delete"], ["cmd", "shift", "delete"], ["cmd", "option", "delete"]].contains(where: is_) { return "press \(label) (deletes)" }
    if [["cmd", "return"], ["cmd", "shift", "d"]].contains(where: is_) { return "press \(label) (sends)" }
    if [["cmd", "q"], ["cmd", "w"], ["cmd", "option", "q"]].contains(where: is_) { return "press \(label) (closes or quits an app)" }
    return nil
}

// MARK: - keys (Freefall Keys.swift and KeyboardLayout.swift)

let namedKeys: [String: UInt16] = [
    "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53, "forwarddelete": 117, "home": 115, "end": 119,
    "pageup": 116, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126, "capslock": 57,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "cmd": 55, "shift": 56, "option": 58, "control": 59, "fn": 63,
]
let modifierFlags: [String: UInt64] = ["shift": 0x0002_0000, "control": 0x0004_0000, "option": 0x0008_0000, "cmd": 0x0010_0000, "fn": 0x0080_0000]

/// Characters to key codes on the person's current layout (AZERTY's "q" is key 0), as Freefall does.
func layoutTable() -> [String: (UInt16, UInt64)] {
    guard let src = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue() ?? TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue(),
          let raw = TISGetInputSourceProperty(src, kTISPropertyUnicodeKeyLayoutData) else { return [:] }
    let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
    let kbdType = UInt32(LMGetKbdType())
    var out: [String: (UInt16, UInt64)] = [:]
    data.withUnsafeBytes { (buf: UnsafeRawBufferPointer) in
        guard let layout = buf.baseAddress?.assumingMemoryBound(to: UCKeyboardLayout.self) else { return }
        for (ucMod, flags) in [(UInt32(0), UInt64(0)), (UInt32((shiftKey >> 8) & 0xff), modifierFlags["shift"]!)] {
            for code in Array(UInt16(0)...50) + [93, 94] {
                var dead: UInt32 = 0, len = 0
                var chars = [UniChar](repeating: 0, count: 4)
                guard UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), ucMod, kbdType, OptionBits(kUCKeyTranslateNoDeadKeysMask), &dead, chars.count, &len, &chars) == noErr, len == 1 else { continue }
                let s = String(utf16CodeUnits: chars, count: len).lowercased()
                if out[s] == nil { out[s] = (code, flags) }
            }
        }
    }
    return out
}

// MARK: - posting events (Freefall EventPoster.swift, drive mode)

let source: CGEventSource? = {
    let s = CGEventSource(stateID: .privateState)
    s?.userData = eventTag
    s?.localEventsSuppressionInterval = 0
    return s
}()

func post(_ ev: CGEvent?, flags: UInt64 = 0) throws {
    guard let ev else { throw Fail.msg("could not make the event") }
    ev.setIntegerValueField(.eventSourceUserData, value: eventTag)
    if flags != 0 { ev.flags = CGEventFlags(rawValue: flags) }
    ev.post(tap: .cghidEventTap)
}

enum Fail: Error { case msg(String) }

func mouse(_ type: CGEventType, _ p: CGPoint, _ button: CGMouseButton, clicks: Int64 = 1) throws {
    let ev = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: button)
    ev?.setIntegerValueField(.mouseEventClickState, value: clicks)
    try post(ev)
}

func typeText(_ text: String) throws {
    for ch in text.replacingOccurrences(of: "\r\n", with: "\n") {
        if ch == "\n" || ch == "\r" || ch == "\t" {
            let code: UInt16 = ch == "\t" ? 48 : 36
            try post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true))
            try post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false))
        } else {
            let units = Array(String(ch).utf16)
            for down in [true, false] {
                let ev = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                units.withUnsafeBufferPointer { ev?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: $0.baseAddress) }
                try post(ev)
            }
        }
        usleep(8000)
    }
}

func pressKeys(_ keys: [String]) throws {
    let table = layoutTable()
    var flags: UInt64 = 0
    var strokes: [(UInt16, UInt64)] = []
    for k in keys.map(canon) {
        if let f = modifierFlags[k] { flags |= f; strokes.append((namedKeys[k]!, 0)); continue }
        if let c = namedKeys[k] { strokes.append((c, 0)); continue }
        guard k.count == 1, let s = table[k] else { throw Fail.msg("unsupported key: \(k)") }
        strokes.append(s)
    }
    var held: UInt64 = 0
    for (code, extra) in strokes {
        if let name = namedKeys.first(where: { $0.value == code })?.key, let f = modifierFlags[name] { held |= f }
        try post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true), flags: held | extra)
        usleep(15000)
    }
    for (code, extra) in strokes.reversed() {
        try post(CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false), flags: (flags & ~(modifierFlags.first(where: { namedKeys[$0.key] == code })?.value ?? 0)) | extra)
        if let name = namedKeys.first(where: { $0.value == code })?.key, let f = modifierFlags[name] { flags &= ~f }
        usleep(15000)
    }
}

func userHoldsModifier() -> Bool {
    let f = CGEventSource.flagsState(.hidSystemState).rawValue
    return f & (0x0002_0000 | 0x0004_0000 | 0x0008_0000 | 0x0010_0000) != 0
}

// MARK: - accessibility (Freefall AX.swift, SecureFieldMask.swift)

struct Elem { var role = "", name = "", context = "", secure = false }

func attr(_ e: AXUIElement, _ a: String) -> AnyObject? {
    var v: AnyObject?
    return AXUIElementCopyAttributeValue(e, a as CFString, &v) == .success ? v : nil
}

func elem(_ e: AXUIElement) -> Elem {
    let role = attr(e, kAXRoleAttribute) as? String ?? "", sub = attr(e, kAXSubroleAttribute) as? String ?? ""
    let name = [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute]
        .lazy.compactMap { attr(e, $0) as? String }.first { !$0.isEmpty } ?? ""
    var context = ""
    if let w = attr(e, kAXWindowAttribute) { context = attr(w as! AXUIElement, kAXTitleAttribute) as? String ?? "" }
    return Elem(role: role, name: name, context: context, secure: sub == "AXSecureTextField" || role == "AXSecureTextField")
}

func elementAt(_ p: CGPoint) -> Elem? {
    var el: AXUIElement?
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &el) == .success, let el else { return nil }
    return elem(el)
}

func focused() -> Elem? {
    guard let f = attr(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute) else { return nil }
    var e = elem(f as! AXUIElement)
    if passwordHint(e.name) { e.secure = true }
    return e
}

// MARK: - state files and the action

func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
func readMs(_ p: String) -> Int64 { Int64((try? String(contentsOfFile: p, encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "") ?? 0 }
func writeMs(_ p: String, _ v: Int64) { try? String(v).write(toFile: p + ".tmp", atomically: false, encoding: .utf8); rename(p + ".tmp", p) }

func elemJSON(_ e: Elem?) -> Any { e.map { ["role": $0.role, "name": $0.name, "window": $0.context] } ?? NSNull() }

func act(_ a: [String: Any]) -> [String: Any] {
    let state = a["state"] as? String
    if let d = state {
        if FileManager.default.fileExists(atPath: d + "/stop") { return ["stopped": true, "note": "The person pressed Esc twice and took back control."] }
        let user = readMs(d + "/user")
        if user > readMs(d + "/agent") { return ["paused": true, "user_at": user, "note": "The person used their own mouse or keyboard, so IT support paused."] }
    }
    guard AXIsProcessTrusted() else { return ["error": "IT Support Helper needs Accessibility in System Settings > Privacy & Security to control the mouse and keyboard. Ask the person to allow it."] }
    if userHoldsModifier() { return ["paused": true, "note": "The person is holding Shift, Control, Option or Command."] }
    let confirmed = a["confirmed"] as? Bool ?? false
    let action = a["action"] as? String ?? ""
    let screen = CGDisplayBounds(CGMainDisplayID())
    func num(_ k: String) -> Double? { (a[k] as? NSNumber)?.doubleValue }
    func at(_ kx: String, _ ky: String) throws -> CGPoint {
        guard let x = num(kx), let y = num(ky) else { throw Fail.msg("\(kx) and \(ky) missing") }
        let iw = num("img_w") ?? 0, ih = num("img_h") ?? 0
        guard iw > 0, ih > 0 else { throw Fail.msg("no screenshot size: take a screenshot first") }
        guard (0...iw).contains(x), (0...ih).contains(y) else { throw Fail.msg("(\(x), \(y)) is outside the screenshot (\(iw) x \(ih))") }
        return CGPoint(x: screen.minX + (x + 0.5) * screen.width / iw, y: screen.minY + (y + 0.5) * screen.height / ih)
    }
    var out: [String: Any]
    do {
        switch action {
        case "click", "double_click", "right_click", "middle_click":
            let p = try at("x", "y"), target = elementAt(p)
            if !confirmed, let t = target, let why = clickReason(t.name, t.context) { return ["needs_ok": true, "why": why, "target": elemJSON(target)] }
            let b = action == "right_click" || a["button"] as? String == "right" ? CGMouseButton.right : action == "middle_click" ? .center : .left
            let (down, up): (CGEventType, CGEventType) = b == .right ? (.rightMouseDown, .rightMouseUp) : b == .center ? (.otherMouseDown, .otherMouseUp) : (.leftMouseDown, .leftMouseUp)
            try mouse(.mouseMoved, p, b)
            usleep(40000)
            let n = action == "double_click" ? 2 : max(1, min(3, (a["count"] as? Int) ?? 1))
            for i in 1...n {
                try mouse(down, p, b, clicks: Int64(i)); usleep(25000)
                try mouse(up, p, b, clicks: Int64(i)); usleep(60000)
            }
            out = ["ok": true, "did": "\(action) at (\(Int(num("x") ?? 0)), \(Int(num("y") ?? 0)))", "target": elemJSON(target)]
        case "move":
            try mouse(.mouseMoved, try at("x", "y"), .left)
            out = ["ok": true, "did": "moved the pointer"]
        case "drag":
            let p = try at("x", "y"), q = try at("to_x", "to_y"), target = elementAt(q)
            if !confirmed, let t = target, risky(t.name) { return ["needs_ok": true, "why": "drop onto \"\(t.name)\"", "target": elemJSON(target)] }
            try mouse(.mouseMoved, p, .left); try mouse(.leftMouseDown, p, .left)
            for i in 1...12 {
                let f = Double(i) / 12; usleep(20000)
                try mouse(.leftMouseDragged, CGPoint(x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f), .left)
            }
            try mouse(.leftMouseUp, q, .left)
            out = ["ok": true, "did": "dragged", "target": elemJSON(target)]
        case "scroll":
            let p = try at("x", "y")
            try mouse(.mouseMoved, p, .left)
            let dy = Int32(max(-50, min(50, num("dy") ?? 0))), dx = Int32(max(-50, min(50, num("dx") ?? 0)))
            let ev = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0)
            ev?.location = p
            try post(ev)
            out = ["ok": true, "did": "scrolled \(dy) lines"]
        case "type":
            guard let text = a["text"] as? String else { throw Fail.msg("text missing") }
            guard text.count <= 2000 else { throw Fail.msg("at most 2000 characters at a time") }
            let target = focused()
            if target?.secure == true { return ["refused": true, "note": "That's a password field. Only the person types passwords: ask them to."] }
            if !confirmed, text.contains("\n") || text.contains("\r") { return ["needs_ok": true, "why": "type text with a line break (it presses Return, which can send)", "target": elemJSON(target)] }
            try typeText(text)
            out = ["ok": true, "did": "typed \(text.count) characters", "target": elemJSON(target)]
        case "key":
            let keys: [String] = (a["keys"] as? [String]) ?? ((a["keys"] as? String)?.split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty } ?? [])
            guard (1...4).contains(keys.count) else { throw Fail.msg("give 1 to 4 keys, e.g. \"cmd+space\" or \"return\"") }
            let f = focused()
            if !confirmed {
                var why = comboReason(keys)
                if why == nil, keys.count == 1, ["return", "space"].contains(canon(keys[0])), let f, let r = clickReason(f.name, f.context) {
                    why = r.replacingOccurrences(of: "click", with: "press \(keys[0]) on", options: [], range: r.range(of: "click"))
                }
                if let why { return ["needs_ok": true, "why": why, "target": elemJSON(f)] }
            }
            try pressKeys(keys)
            out = ["ok": true, "did": "pressed \(keys.joined(separator: "+"))", "target": elemJSON(f)]
        case "": throw Fail.msg("action missing")
        default: throw Fail.msg("unknown action \(action)")
        }
    } catch Fail.msg(let m) {
        return ["error": m]
    } catch {
        return ["error": "\(error)"]
    }
    if let d = state { usleep(120000); writeMs(d + "/agent", nowMs()) }
    return out
}

// MARK: - the watcher (Freefall InputTap.swift and Safety.swift's InputArbiter)

final class Arbiter {
    var moves: [(Double, Double, Double)] = []
    var lastEscape: Double?
    let window: Double, minTravel: Double
    init(assistive: Bool) { window = assistive ? 0.5 : 0.25; minTravel = assistive ? 48 : 0 }
    /// 0 ignore, 1 pause, 2 stop
    func observe(_ type: CGEventType, keyCode: Int64, ours: Bool, t: Double, p: CGPoint) -> Int {
        if ours { return 0 }
        switch type {
        case .keyDown:
            if keyCode == 53 {
                if let l = lastEscape, t - l <= 1 { lastEscape = nil; return 2 }
                lastEscape = t
            }
            return 1
        case .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            return 1
        case .flagsChanged:
            return CGEventSource.flagsState(.hidSystemState).rawValue & 0x001F_0000 != 0 ? 1 : 0
        case .mouseMoved:
            moves = moves.filter { t - $0.0 <= window } + [(t, p.x, p.y)]
            guard moves.count >= 3 else { return 0 }
            if minTravel > 0, let a = moves.first { return hypot(p.x - a.1, p.y - a.2) >= minTravel ? 1 : 0 }
            return 1
        default: return 0
        }
    }
}

var watchDir = ""
var arbiter = Arbiter(assistive: false)

func watch(_ dir: String, assistive: Bool) -> Int32 {
    watchDir = dir
    arbiter = Arbiter(assistive: assistive)
    try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    let types: [CGEventType] = [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
    let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
    let cb: CGEventTapCallBack = { _, type, event, _ in
        let ours = event.getIntegerValueField(.eventSourceUserData) == eventTag
        let d = arbiter.observe(type, keyCode: event.getIntegerValueField(.keyboardEventKeycode), ours: ours, t: ProcessInfo.processInfo.systemUptime, p: event.location)
        if d >= 1 { writeMs(watchDir + "/user", nowMs()) }
        if d == 2 { try? String(nowMs()).write(toFile: watchDir + "/stop", atomically: true, encoding: .utf8) }
        return Unmanaged.passUnretained(event)
    }
    guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: cb, userInfo: nil) else {
        FileHandle.standardError.write("vit-drive watch: cannot watch the keyboard and mouse (IT Support Helper needs Input Monitoring in System Settings > Privacy & Security)\n".data(using: .utf8)!)
        return 1
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(nil, tap, 0), .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    CFRunLoopRun()
    return 0
}

// MARK: - the screenshot (ScreenCaptureKit, so macOS counts it as IT Support Helper's, like the clicks)

/// The main display as a JPEG no bigger than `maxSide` pixels; returns its size.
func screenshot(_ path: String, maxSide: Int) -> [String: Any] {
    var out: [String: Any] = ["error": "the screenshot timed out"]
    let done = DispatchSemaphore(value: 0)
    Task {
        defer { done.signal() }
        do {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
                out = ["error": "no display"]; return
            }
            let scale = min(1.0, Double(maxSide) / Double(max(display.width, display.height) * 2))
            let config = SCStreamConfiguration()
            config.width = max(1, Int(Double(display.width * 2) * scale))
            config.height = max(1, Int(Double(display.height * 2) * scale))
            config.showsCursor = true
            let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: []), configuration: config)
            guard let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
                out = ["error": "can't write \(path)"]; return
            }
            CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: 0.75] as CFDictionary)
            out = CGImageDestinationFinalize(dest) ? ["w": image.width, "h": image.height] : ["error": "can't write \(path)"]
        } catch {
            out = ["error": "screenshot failed: \(error.localizedDescription) (macOS needs Screen Recording allowed for IT Support Helper)"]
        }
    }
    if done.wait(timeout: .now() + 20) == .timedOut { return ["error": "the screenshot timed out"] }
    return out
}

// MARK: - main

func printJSON(_ o: [String: Any]) {
    let d = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{}".utf8)
    print(String(data: d, encoding: .utf8) ?? "{}")
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "do":
    guard args.count > 2, let d = args[2].data(using: .utf8), var a = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else {
        printJSON(["error": "bad JSON"]); exit(2)
    }
    // flags the helper script adds: where the watcher keeps its state, and the person's OK
    if let i = args.firstIndex(of: "--state"), i + 1 < args.count { a["state"] = args[i + 1] }
    let confirmed = args.contains("--confirmed")
    if confirmed { a["confirmed"] = true }
    var out = act(a)
    if confirmed, out["ok"] != nil { out["confirmed_by_person"] = true }
    printJSON(out)
    exit(out["error"] == nil ? 0 : 1)
case "watch":
    exit(watch(args.count > 2 ? args[2] : ".", assistive: args.contains("--assistive")))
case "permissions":
    // asks macOS for what remote control needs (the person sees the system's own prompts) and says what is allowed
    let ax = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    let listen = CGPreflightListenEventAccess() || CGRequestListenEventAccess()
    // the agent works from screenshots: Screen Recording too
    let screen = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
    printJSON(["accessibility": ax, "input_monitoring": listen, "screen_recording": screen])
    exit(ax && listen ? 0 : 1)
case "screenshot":
    let r = screenshot(args.count > 2 ? args[2] : "screen.jpg", maxSide: args.count > 3 ? Int(args[3]) ?? 1600 : 1600)
    printJSON(r)
    exit(r["error"] == nil ? 0 : 1)
case "check":
    // what is allowed now, without asking
    let ax = AXIsProcessTrusted(), listen = CGPreflightListenEventAccess()
    printJSON(["accessibility": ax, "input_monitoring": listen, "screen_recording": CGPreflightScreenCaptureAccess()])
    exit(ax && listen ? 0 : 1)
case "version":
    print("vit-drive 1.0.0 (mac)")
default:
    FileHandle.standardError.write("usage: vit-drive do '<json>' [--state <dir>] [--confirmed] | watch <state dir> [--assistive] | screenshot <out.jpg> [max] | permissions | check | version\n".data(using: .utf8)!)
    exit(2)
}
