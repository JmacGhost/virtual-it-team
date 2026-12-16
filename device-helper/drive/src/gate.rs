//! What asks the person first: a click, key or typed text that could send, delete, pay, sign in,
//! install or end the session. Ported from Freefall's safety gate (src/freefall/safety/gate.py and
//! decide/local.py, MIT licence, see THIRD-PARTY-NOTICES.md): the same risky words in eight languages,
//! the "backs out" button names and the shortcut lists, plus a few IT-specific words (install, restart,
//! shut down, sign out). Pure, so it is tested on any OS. The Mac copy (mac/vit-drive.swift) has the same
//! lists; tests/remote-drive.test.mjs checks the two stay the same.

/// Words and phrases matched on whole words (letters and digits; `_` and `-` count as spaces).
// RISKY-WORDS-START
pub const RISKY_WORDS: &[&str] = &[
    // en (Freefall's RISKY pattern, written out)
    "send", "sends", "sending", "sent", "submit", "submits", "submitting", "submission", "submissions",
    "reply", "replies", "replying", "forward", "forwards", "forwarding", "publish", "publishes", "publishing",
    "post", "posts", "posting", "tweet", "tweets", "tweeting", "delete", "deletes", "deleting", "deletion",
    "deletions", "remove", "removes", "removing", "removal", "erase", "erases", "erasing", "erasure", "trash",
    "trashes", "trashing", "empty trash", "empty the trash", "emptying trash", "emptying the trash", "permanently",
    "uninstall", "uninstalls", "uninstalling", "format", "rm -rf", "drop table", "buy", "buys", "buying",
    "purchase", "purchases", "purchasing", "pay", "pays", "paying", "payment", "payments", "checkout",
    "place order", "place an order", "place the order", "place your order", "places order", "placing order",
    "place orders", "order now", "transfer", "transfers", "transferring", "wire", "wires", "password",
    "passwords", "passcode", "passcodes", "passphrase", "passphrases", "credential", "credentials", "api key",
    "api keys", "secret key", "secret keys", "private key", "private keys", "unsubscribe", "unsubscribes",
    "unsubscribing", "sign in", "signs in", "signing in", "signin", "log in", "logs in", "logging in", "login",
    "logins", "resend", "resends", "resending",
    // IT support additions: installing software, and anything that ends the person's session
    "install", "installs", "installing", "reinstall", "restart", "restarts", "reboot", "shut down", "shutdown",
    "log out", "logout", "sign out", "signout", "reset", "factory reset", "erase all", "wipe",
    // es
    "envía", "enviar", "envia", "manda", "mandar", "borra", "borrar", "elimina", "eliminar", "compra", "comprar",
    "paga", "pagar", "publica", "publicar", "transfiere", "transferir", "suprimir", "pago", "contraseña",
    "iniciar sesión", "darse de baja", "darme de baja", "cancelar suscripción", "cancelar la suscripción",
    "realizar pedido", "enviando", "envío", "envíos", "eliminando", "eliminación", "borrando", "pagando", "pagos",
    "comprando", "contraseñas", "suprime", "suprimiendo",
    // fr
    "envoie", "envoyer", "supprime", "supprimer", "efface", "effacer", "achète", "acheter", "paie", "paye",
    "payer", "publie", "publier", "transfère", "transférer", "virement", "soumettre", "retirer", "paiement",
    "mot de passe", "se connecter", "connexion", "se désabonner", "désabonner", "se désinscrire", "désinscrire",
    "commander", "valider la commande", "envoyez", "envoyant", "envoi", "supprimez", "supprimant", "suppression",
    "payez", "payant", "paiements", "achetez", "achat", "effacez", "publiez", "soumettez", "mots de passe",
    "connectez vous", "désabonnez vous",
    // de
    "sende", "senden", "schick", "schicke", "schicken", "lösche", "löschen", "kaufe", "kaufen", "bezahle",
    "bezahlen", "zahle", "zahlen", "veröffentliche", "veröffentlichen", "überweise", "überweisen", "absenden",
    "abschicken", "einreichen", "entfernen", "zahlung", "passwort", "kennwort", "anmelden", "einloggen",
    "abbestellen", "bestellen", "zahlungspflichtig bestellen", "sendet", "versenden", "versende", "verschicken",
    "löscht", "löschung", "kauft", "kauf", "bezahlung", "zahlungen", "passwörter", "kennwörter", "entferne",
    "anmeldung",
    // pt
    "envie", "apague", "apagar", "exclua", "excluir", "compre", "pague", "publique", "transfira", "senha",
    "pagamento", "finalizar compra", "cancelar inscrição", "envio", "excluindo", "exclusão", "apagando",
    "pagamentos", "senhas", "remover", "removendo",
    // ru
    "отправь", "отправить", "удали", "удалить", "купи", "купить", "оплати", "оплатить", "опубликуй",
    "опубликовать", "переведи", "перевести", "отправка", "удаление", "стереть", "оплата", "пароль", "войти",
    "вход", "отписаться", "заказать", "оформить заказ", "отправки", "отправляю", "отправлять", "отправляет",
    "отправьте", "удаления", "удаляю", "удалять", "удаляет", "удалите", "оплаты", "оплачиваю", "оплатите",
    "покупка", "покупки", "купите", "пароли", "пароля", "паролем", "войдите", "отпишитесь", "отписка",
];
/// Scripts without spaces between words (and Arabic and Hindi, as Freefall does): matched anywhere in the text.
pub const RISKY_PLAIN: &[&str] = &[
    "أرسل", "ارسل", "احذف", "امسح", "اشتر", "ادفع", "انشر", "حذف", "إرسال", "ارسال", "دفع", "شراء", "نشر", "إزالة",
    "ازالة", "حوالة", "تحويل الأموال", "تحويل الاموال", "تحويل المبلغ", "تحويل مالي", "كلمة المرور", "كلمات المرور",
    "كلمة السر", "تسجيل الدخول", "إلغاء الاشتراك", "الغاء الاشتراك", "يرسل", "ترسل",
    "भेज", "हटा", "मिटा", "डिलीट", "खरीद", "भुगतान", "सबमिट", "जमा करें", "पासवर्ड", "लॉग इन", "लॉगिन", "साइन इन",
    "सदस्यता रद्द", "अनसब्सक्राइब", "ऑर्डर करें",
    "发送", "删除", "购买", "付款", "支付", "发布", "转账", "提交", "登录", "登入", "密码", "退订", "取消订阅", "下单", "移除",
    "清空回收站", "清空废纸篓", "發送", "刪除", "購買", "轉帳", "密碼", "取消訂閱",
    "送信", "送って", "削除", "購入", "支払", "投稿", "送金", "提出", "ログイン", "サインイン", "パスワード", "配信停止", "購読解除",
    "登録解除", "注文する", "注文を確定", "注文確定", "消去",
    "보내", "전송", "삭제", "구매", "결제", "게시", "송금", "제출", "로그인", "비밀번호", "구독 취소", "구독취소", "수신 거부",
    "수신거부", "주문하", "주문 확정", "지우기", "제거", "탈퇴", "보냈", "보낼", "삭제하", "구입", "송신",
];
/// Buttons that back out of a dialog: never asked about, even in a dialog whose text is risky.
pub const BACKS_OUT: &[&str] = &[
    "cancel", "no", "not now", "close", "back", "dismiss", "never mind", "cancelar", "cerrar", "annuler", "fermer",
    "non", "abbrechen", "schließen", "nein", "fechar", "não", "отмена", "отменить", "закрыть", "нет", "إلغاء", "الغاء",
    "إغلاق", "اغلاق", "لا", "रद्द करें", "रद्द", "बंद करें", "नहीं", "取消", "关闭", "關閉", "否", "キャンセル", "閉じる",
    "いいえ", "취소", "닫기", "아니요", "아니오",
];
// RISKY-WORDS-END

/// Names and labels that mark a password field, for fields the toolkit doesn't flag as one.
// PASSWORD-WORDS-START
pub const PASSWORD_WORDS: &[&str] = &[
    "password", "passcode", "passphrase", "pin", "pin code", "contraseña", "mot de passe", "passwort", "kennwort",
    "senha", "пароль", "密码", "密碼", "パスワード", "비밀번호",
];
// PASSWORD-WORDS-END

/// A label or name that says "password" (or a hidden field's dots): typing there is refused.
pub fn password_hint(text: &str) -> bool {
    let ws = words(text);
    let lower = text.to_lowercase();
    PASSWORD_WORDS.iter().any(|p| has_phrase(&ws, p) || (!p.is_ascii() && lower.contains(p)))
        || (!text.is_empty() && text.chars().all(|c| matches!(c, '•' | '●' | '*' | '∙' | '⏺')))
}

/// Lower case, with `_` and `-` read as spaces (an unlabelled icon button's only name is often an id
/// such as `send_button`), split into words of letters and digits.
fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

fn has_phrase(ws: &[String], phrase: &str) -> bool {
    let p = words(phrase);
    !p.is_empty() && ws.windows(p.len()).any(|w| w == p.as_slice())
}

/// A risky word in `text`. "Cancel" alone backs out; "cancel my subscription / order / plan / account /
/// membership" is risky (Freefall's rule).
pub fn risky(text: &str) -> bool {
    let ws = words(text);
    if RISKY_WORDS.iter().any(|p| has_phrase(&ws, p)) {
        return true;
    }
    let lower = text.to_lowercase();
    if RISKY_PLAIN.iter().any(|p| lower.contains(p)) {
        return true;
    }
    ws.iter().enumerate().any(|(i, w)| {
        matches!(w.as_str(), "cancel" | "cancels" | "canceling" | "cancelling")
            && ws[i + 1..].iter().take(3).any(|n| {
                matches!(n.as_str(), "subscription" | "subscriptions" | "membership" | "plan" | "account" | "order" | "orders")
            })
    })
}

/// A button that backs out of what it is in ("Cancel", "Don't save", "Keep editing").
pub fn backs_out(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    let n = n.trim_end_matches(['.', '…']).trim();
    BACKS_OUT.contains(&n) || n.starts_with("don't") || n.starts_with("don’t") || n.starts_with("dont ") || n.starts_with("keep ")
}

/// Why a click on an element named `name` (in a window or dialog whose text is `context`) asks first, if it does.
pub fn click_reason(name: &str, context: &str) -> Option<String> {
    let name = name.trim();
    if !name.is_empty() && backs_out(name) {
        return None;
    }
    if !name.is_empty() && risky(name) {
        return Some(format!("click \"{}\"", short(name)));
    }
    if !context.trim().is_empty() && risky(context) {
        return Some(format!("click {} in \"{}\"", if name.is_empty() { "a button".to_string() } else { format!("\"{}\"", short(name)) }, short(context)));
    }
    None
}

/// Shortcuts that delete files, send, or quit or close: they always ask. `keys` are names as given
/// ("cmd+shift+d"); `os` is "mac", "windows" or "linux".
pub fn combo_reason(keys: &[String], os: &str) -> Option<String> {
    let set: Vec<String> = keys.iter().map(|k| canon(k)).collect();
    let has = |want: &[&str]| want.len() == set.len() && want.iter().all(|w| set.iter().any(|s| s == w));
    let (delete, send, close): (&[&[&str]], &[&[&str]], &[&[&str]]) = if os == "mac" {
        (
            &[&["cmd", "delete"], &["cmd", "shift", "delete"], &["cmd", "option", "delete"]],
            &[&["cmd", "return"], &["cmd", "shift", "d"]],
            &[&["cmd", "q"], &["cmd", "w"], &["cmd", "option", "q"]],
        )
    } else {
        (
            &[&["shift", "forwarddelete"]],
            &[&["control", "return"], &["option", "s"]],
            &[&["option", "f4"], &["control", "w"], &["control", "q"], &["control", "shift", "w"]],
        )
    };
    let label = keys.join("+");
    if delete.iter().any(|c| has(c)) {
        return Some(format!("press {label} (deletes)"));
    }
    if send.iter().any(|c| has(c)) {
        return Some(format!("press {label} (sends)"));
    }
    if close.iter().any(|c| has(c)) {
        return Some(format!("press {label} (closes or quits an app)"));
    }
    None
}

/// Return or Space act on whatever has focus: they ask when the focused element is risky.
pub fn key_reason(keys: &[String], focused_name: &str, focused_context: &str) -> Option<String> {
    if keys.len() == 1 && matches!(canon(&keys[0]).as_str(), "return" | "space") {
        return click_reason(focused_name, focused_context).map(|r| r.replacen("click", &format!("press {} on", keys[0]), 1));
    }
    None
}

/// Typed text with a line break presses Return part way through, which can send a message.
pub fn type_reason(text: &str) -> Option<String> {
    if text.contains('\n') || text.contains('\r') {
        return Some("type text with a line break (it presses Return, which can send)".into());
    }
    None
}

/// One spelling per key: "ctrl" is "control", "alt" is "option", "enter" is "return", "win"/"super" is "cmd".
pub fn canon(k: &str) -> String {
    let k = k.trim().to_lowercase();
    match k.as_str() {
        "ctrl" | "leftcontrol" => "control",
        "alt" | "opt" | "leftoption" => "option",
        "enter" => "return",
        "win" | "super" | "meta" | "command" | "windows" => "cmd",
        "esc" => "escape",
        "backspace" => "delete",
        "del" => "forwarddelete",
        _ => k.as_str(),
    }
    .to_string()
}

fn short(s: &str) -> String {
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.chars().count() > 60 { format!("{}…", s.chars().take(60).collect::<String>()) } else { s }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn k(s: &str) -> Vec<String> {
        s.split('+').map(str::to_string).collect()
    }

    #[test]
    fn risky_names_ask_and_backing_out_does_not() {
        for n in ["Send", "Delete selected", "send_button", "Pay now", "Sign in", "Install", "Restart now", "Empty Trash", "Löschen", "Supprimer", "发送", "削除", "Cancel my subscription", "Shut Down…"] {
            assert!(click_reason(n, "").is_some(), "{n}");
        }
        for n in ["Cancel", "Don't Save", "Keep editing", "OK", "Wi-Fi", "Open", "Sender details", "Settings", "Network", ""] {
            assert!(click_reason(n, "").is_none(), "{n}");
        }
        assert!(click_reason("OK", "Delete Report 12? This cannot be undone.").is_some(), "a risky dialog asks");
        assert!(click_reason("Cancel", "Delete Report 12?").is_none(), "unless the button backs out");
        assert!(!risky("Cancel"), "cancel alone backs out");
        assert!(risky("cancel the order"));
    }

    #[test]
    fn shortcuts_and_typing() {
        assert!(combo_reason(&k("cmd+shift+d"), "mac").is_some());
        assert!(combo_reason(&k("cmd+backspace"), "mac").is_some());
        assert!(combo_reason(&k("ctrl+enter"), "windows").is_some());
        assert!(combo_reason(&k("alt+f4"), "windows").is_some());
        assert!(combo_reason(&k("cmd+c"), "mac").is_none());
        assert!(combo_reason(&k("ctrl+c"), "linux").is_none());
        assert!(key_reason(&k("return"), "Send", "").is_some());
        assert!(key_reason(&k("return"), "Search", "").is_none());
        assert!(type_reason("hello\nworld").is_some());
        assert!(type_reason("printer-2.office.local").is_none());
        for t in ["Password:", "Enter your passcode", "Mot de passe", "PIN", "••••"] {
            assert!(password_hint(t), "{t}");
        }
        for t in ["Username", "Spinner", "Printer name", ""] {
            assert!(!password_hint(t), "{t}");
        }
    }
}
