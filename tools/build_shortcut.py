#!/usr/bin/env python3
"""Build the "Passbook SMS" iOS Shortcut and sign it so anyone can import it.

    python3 tools/build_shortcut.py          # writes shortcuts/Passbook-SMS.shortcut

What the Shortcut does (run by ONE Message automation that fires on every SMS):
  1. Asks once, on import, for your Passbook web address (nothing is asked when it runs).
  2. Takes the message text it was given. Run by hand from the Shortcuts app (no input),
     it asks you to type or paste a message instead, so you can test it.
  3. A loose check so Safari doesn't open for every chat message: the text must show an
     amount (Rs / INR / ₹ followed by a number) or say debited / credited. No sender or OTP
     filtering here; Passbook's parser decides what is a transaction.
  4. Opens  <your address>#sms=<message, URL-encoded>  in Safari.
     The text sits after the '#', so it never reaches any server.

Signing uses macOS's own `shortcuts sign --mode anyone` (needs a Mac signed in to iCloud).
"""
import plistlib
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'shortcuts'
UNSIGNED = OUT_DIR / 'Passbook-SMS.unsigned.shortcut'
SIGNED = OUT_DIR / 'Passbook-SMS.shortcut'

OBJ = '\ufffc'  # placeholder character Shortcuts uses for an inserted variable

DEFAULT_URL = 'https://YOUR-NAME.github.io/pf-mobile/'
# Loose "looks like money" check (ICU regex, case-insensitive). Kept in sync with tests/shortcut.test.mjs.
MONEY_PATTERN = r'(?i)(?:rs\.?|inr|₹)\s*\d|\b(?:debited|credited)\b'

# Accept any input type, so an automation's Message (or its Content text) always gets through.
INPUT_CLASSES = [
    'WFAppStoreAppContentItem', 'WFArticleContentItem', 'WFContactContentItem', 'WFDateContentItem',
    'WFEmailAddressContentItem', 'WFGenericFileContentItem', 'WFImageContentItem', 'WFiTunesProductContentItem',
    'WFLocationContentItem', 'WFDCMapsLinkContentItem', 'WFAVAssetContentItem', 'WFPDFContentItem',
    'WFPhoneNumberContentItem', 'WFRichTextContentItem', 'WFSafariWebPageContentItem', 'WFStringContentItem',
    'WFURLContentItem',
]


def uid():
    return str(uuid.uuid4()).upper()


def out(action_uuid, name):
    return {'Type': 'ActionOutput', 'OutputUUID': action_uuid, 'OutputName': name}


def shortcut_input(prop=None):
    a = {'Type': 'ExtensionInput'}
    if prop:
        a['Aggrandizements'] = [{'Type': 'WFPropertyVariableAggrandizement', 'PropertyName': prop}]
    return a


def tokens(*parts):
    """Build a WFTextTokenString from plain strings and attachment dicts."""
    s, attach = '', {}
    for p in parts:
        if isinstance(p, str):
            s += p
        else:
            attach[f'{{{len(s)}, 1}}'] = p
            s += OBJ
    return {'Value': {'string': s, 'attachmentsByRange': attach}, 'WFSerializationType': 'WFTextTokenString'}


def var(attachment):
    return {'Value': attachment, 'WFSerializationType': 'WFTextTokenAttachment'}


def action(ident, **params):
    return {'WFWorkflowActionIdentifier': ident, 'WFWorkflowActionParameters': params}


def build():
    u_url, u_msg, u_match, u_enc, u_link = (uid() for _ in range(5))
    group = uid()
    actions = [
        # 0: your app address (import question; asked once when the shortcut is added)
        action('is.workflow.actions.gettext', UUID=u_url, CustomOutputName='Passbook address',
               WFTextActionText=DEFAULT_URL),
        # 1: the message as plain text (Shortcut Input; a Message object turns into its text)
        action('is.workflow.actions.gettext', UUID=u_msg, CustomOutputName='Message text',
               WFTextActionText=tokens(shortcut_input())),
        # 2: does it look like money?
        action('is.workflow.actions.text.match', UUID=u_match, WFMatchTextPattern=MONEY_PATTERN,
               text=tokens(out(u_msg, 'Message text')), WFMatchTextCaseSensitive=False),
        # 3: if it matched
        action('is.workflow.actions.conditional', GroupingIdentifier=group, WFControlFlowMode=0,
               WFCondition=100, WFInput={'Type': 'Variable', 'Variable': var(out(u_match, 'Matches'))}),
        # 4: URL-encode the message text
        action('is.workflow.actions.urlencode', UUID=u_enc, WFEncodeMode='Encode',
               WFInput=tokens(out(u_msg, 'Message text'))),
        # 5: address#sms=encoded
        action('is.workflow.actions.gettext', UUID=u_link, CustomOutputName='Passbook link',
               WFTextActionText=tokens(out(u_url, 'Passbook address'), '#sms=', out(u_enc, 'URL Encoded Text'))),
        # 6: open it in Safari
        action('is.workflow.actions.openurl', WFInput=tokens(out(u_link, 'Passbook link')), Show=True),
        # 7: end if
        action('is.workflow.actions.conditional', GroupingIdentifier=group, WFControlFlowMode=2),
    ]
    return {
        'WFWorkflowClientVersion': '2302.0.4',
        'WFWorkflowMinimumClientVersion': 900,
        'WFWorkflowMinimumClientVersionString': '900',
        'WFWorkflowIcon': {'WFWorkflowIconStartColor': 463140863, 'WFWorkflowIconGlyphNumber': 59511},
        'WFWorkflowTypes': [],
        'WFWorkflowHasShortcutInputVariables': True,
        'WFWorkflowInputContentItemClasses': INPUT_CLASSES,
        'WFWorkflowOutputContentItemClasses': [],
        'WFWorkflowHasOutputFallback': False,
        # Run by hand from the Shortcuts app: ask for a message to test with.
        'WFWorkflowNoInputBehavior': {'Name': 'WFWorkflowNoInputBehaviorAskForInput',
                                      'Parameters': {'ItemClass': 'WFStringContentItem'}},
        'WFWorkflowImportQuestions': [
            {'ActionIndex': 0, 'Category': 'Parameter', 'ParameterKey': 'WFTextActionText',
             'DefaultValue': DEFAULT_URL,
             'Text': 'Your Passbook web address (shown in Passbook under More, Bank SMS automation).'},
        ],
        'WFWorkflowActions': actions,
    }


def main():
    OUT_DIR.mkdir(exist_ok=True)
    with UNSIGNED.open('wb') as f:
        plistlib.dump(build(), f, fmt=plistlib.FMT_BINARY)
    r = subprocess.run(['shortcuts', 'sign', '--mode', 'anyone', '--input', str(UNSIGNED), '--output', str(SIGNED)],
                       capture_output=True, text=True)
    if r.returncode != 0 or not SIGNED.exists():
        sys.exit(f'signing failed: {r.stderr.strip() or r.stdout.strip()}')
    UNSIGNED.unlink()
    print(f'wrote {SIGNED.relative_to(ROOT)} ({SIGNED.stat().st_size} bytes)')


if __name__ == '__main__':
    main()
