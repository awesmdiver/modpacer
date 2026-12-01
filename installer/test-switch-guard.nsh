; The guard for the installer's test-only switches (/TESTROOT, /TESTREG). Included by modpacer.nsi, used by .onInit and un.onInit.
;
; WHY: a test switch that arrives broken used to leave $TESTROOT empty, and an empty $TESTROOT is a REAL run. A nested quote once sent the uninstaller
; "/S /TESTROOT=" and it uninstalled the real ModPacer on that PC. So: a command line that MENTIONS a test switch in any shape is either exactly the
; documented form with a usable scratch folder, or the program quits with exit code 3 having changed nothing. A command line that mentions none of it
; is not touched.
;
; IT READS WINDOWS' OWN COMMAND LINE, not $CMDLINE or GetOptions: NSIS cuts its own copy at " /D=" and " _?=", so a switch placed after either would be
; invisible, and GetOptions forgives quotes and letter case. The program's own path (the first word) is skipped: an install folder may well have "test"
; in its name, and a person's own uninstall must never be refused for that.
;
; THE ONLY ACCEPTED FORM, capitals exactly:   /TESTROOT="X:\full\folder"   and optionally   /TESTREG="Software\ModPacerTest<anything>"

!define TG_EXIT 3
; Windows' command line is copied into an NSIS string (1024 characters), so a longer line that mentions a test switch cannot be judged: refused.
!define TG_MAXLINE 999

Var TgLine      ; a space + the arguments (without the program path)
Var TgFound     ; 1 = $TgLine mentions a test switch in some shape
Var TgNeedle
Var TgHay
Var TgPos       ; where $TgNeedle starts in $TgHay, or -1
Var TgCase      ; 1 = capitals must match
Var TgValue     ; the folder or key between the quotes
Var TgState     ; 0 = the switch is not there in the exact form, 1 = taken out of $TgLine, 2 = it has no closing quote
Var TgOther     ; a folder the scratch folder must stay clear of

!macro TgRefuse
    SetErrorLevel ${TG_EXIT}
    Quit
!macroend

!macro TgLook NEEDLE UN
    StrCpy $TgNeedle `${NEEDLE}`
    Call ${UN}TgFind
!macroend

; In the head (before " _?=" / " /D="), where only switches live.
!macro TgHeadWord NEEDLE UN
    StrCpy $TgHay $R8
    !insertmacro TgLook `${NEEDLE}` "${UN}"
    ${If} $TgPos != -1
        StrCpy $TgFound 1
    ${EndIf}
!macroend

; Anywhere, the folder after " _?=" or " /D=" included: shapes no ordinary Windows path holds.
!macro TgAnyWord NEEDLE UN
    StrCpy $TgHay $TgLine
    !insertmacro TgLook `${NEEDLE}` "${UN}"
    ${If} $TgPos != -1
        StrCpy $TgFound 1
    ${EndIf}
!macroend

!macro TgCutAt NEEDLE UN
    StrCpy $TgHay $R8
    !insertmacro TgLook `${NEEDLE}` "${UN}"
    ${If} $TgPos != -1
        StrCpy $R8 $R8 $TgPos
    ${EndIf}
!macroend

!macro TgClearOf FOLDER UN
    StrCpy $TgOther `${FOLDER}`
    Call ${UN}TgRefuseOverlap
!macroend

!macro TestSwitchGuardFunctions UN

Function ${UN}TgFind
    Push $0
    Push $1
    Push $2
    Push $3
    StrLen $1 $TgNeedle
    StrLen $2 $TgHay
    IntOp $2 $2 - $1
    StrCpy $TgPos -1
    StrCpy $0 0
    tgfind_loop:
        IntCmp $0 $2 0 0 tgfind_done
        StrCpy $3 $TgHay $1 $0
        ${If} $TgCase == 1
            StrCmpS $3 $TgNeedle tgfind_hit tgfind_next
        ${Else}
            StrCmp $3 $TgNeedle tgfind_hit tgfind_next
        ${EndIf}
    tgfind_next:
        IntOp $0 $0 + 1
        Goto tgfind_loop
    tgfind_hit:
        StrCpy $TgPos $0
    tgfind_done:
    Pop $3
    Pop $2
    Pop $1
    Pop $0
FunctionEnd

; Does $TgLine mention a test switch in ANY shape (broken, mis-cased, quoted, cut off, turned into a path by another shell)?
Function ${UN}TgHasTestWords
    StrCpy $TgFound 0
    StrCpy $TgCase 0
    StrCpy $R8 $TgLine
    !insertmacro TgCutAt " _?=" "${UN}"
    !insertmacro TgCutAt " /D=" "${UN}"
    !insertmacro TgHeadWord " /T" "${UN}"     ; no switch of ours or NSIS's starts with T, so a cut-off "/TES" counts too
    !insertmacro TgHeadWord '"/T' "${UN}"
    !insertmacro TgHeadWord " TESTR" "${UN}"
    !insertmacro TgHeadWord '"TESTR' "${UN}"
    !insertmacro TgHeadWord "-TESTR" "${UN}"
    !insertmacro TgAnyWord "/TEST" "${UN}"    ; also what Git Bash makes of /TESTROOT=: C:/.../TESTROOT=...
    !insertmacro TgAnyWord "TESTROOT=" "${UN}"
    !insertmacro TgAnyWord "TESTREG=" "${UN}"
FunctionEnd

; Takes ` <name>"<value>" ` (name given as `/TESTROOT=`, capitals exactly) out of $TgLine.
Function ${UN}TgTake
    StrCpy $TgState 0
    StrCpy $TgValue ""
    StrCpy $TgCase 1
    StrCpy $TgHay $TgLine
    StrCpy $TgNeedle ` $TgNeedle"`
    Call ${UN}TgFind
    ${If} $TgPos == -1
        Return
    ${EndIf}
    StrCpy $R2 $TgLine $TgPos          ; what comes before
    StrLen $R3 $TgNeedle
    IntOp $R3 $R3 + $TgPos
    StrCpy $R4 $TgLine "" $R3          ; from the first character of the value
    StrCpy $TgHay $R4
    StrCpy $TgNeedle `"`
    Call ${UN}TgFind
    ${If} $TgPos == -1
        StrCpy $TgState 2
        Return
    ${EndIf}
    StrCpy $TgValue $R4 $TgPos
    IntOp $R3 $TgPos + 1
    StrCpy $R5 $R4 "" $R3              ; after the closing quote: a space, nothing glued on
    StrCpy $R6 $R5 1
    ${If} $R6 != " "
        StrCpy $TgState 2
        Return
    ${EndIf}
    StrCpy $TgLine "$R2$R5"
    StrCpy $TgState 1
FunctionEnd

; The scratch folder may not be $TgOther, sit inside it, or hold it.
Function ${UN}TgRefuseOverlap
    ${If} $TgOther == ""
        Return
    ${EndIf}
    StrCpy $R2 $TgOther "" -1
    ${If} $R2 == "\"
        StrCpy $TgOther $TgOther -1
    ${EndIf}
    StrCpy $R2 "$TESTROOT\"
    StrCpy $R3 "$TgOther\"
    StrLen $R4 $R3
    StrCpy $R5 $R2 $R4
    ${If} $R5 == $R3
        !insertmacro TgRefuse
    ${EndIf}
    StrLen $R4 $R2
    StrCpy $R5 $R3 $R4
    ${If} $R5 == $R2
        !insertmacro TgRefuse
    ${EndIf}
FunctionEnd

; $R7 must already be the full, plain spelling of itself: Windows would not rewrite it (no "..", ".", "/", doubled "\", trailing dot or space).
Function ${UN}TgRefuseUnlessPlain
    StrCpy $0 $R7
    System::Call 'kernel32::GetFullPathNameW(w r0, i 1000, w .r1, p 0) i .r2'
    ${If} $1 != $R7
        !insertmacro TgRefuse
    ${EndIf}
FunctionEnd

; No folder from $R7 up to the drive may be a link or junction: it could lead anywhere, the real install included.
Function ${UN}TgRefuseLinks
    StrCpy $R6 $R7
    tglink_loop:
        StrLen $R5 $R6
        IntCmp $R5 3 tglink_done tglink_done 0
        StrCpy $0 $R6
        System::Call 'kernel32::GetFileAttributesW(w r0) i .r1'
        ${If} $1 != -1
            IntOp $2 $1 & 0x400
            ${If} $2 != 0
                !insertmacro TgRefuse
            ${EndIf}
        ${EndIf}
        tglink_cut:
            StrCpy $R4 $R6 1 -1
            StrCpy $R6 $R6 -1
            StrCmp $R6 "" tglink_done
            StrCmp $R4 "\" tglink_loop tglink_cut
    tglink_done:
FunctionEnd

; $TESTROOT must be a scratch folder and nothing else.
Function ${UN}TgCheckFolder
    StrLen $R2 $TESTROOT
    IntCmp $R2 4 0 tg_bad 0            ; shorter than X:\a : empty, quotes only, a drive root
    StrCpy $R2 $TESTROOT 2 1
    ${If} $R2 != ":\"
        Goto tg_bad                    ; relative, drive-relative or a network path
    ${EndIf}
    StrCpy $TgHay "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    StrCpy $TgNeedle $TESTROOT 1
    StrCpy $TgCase 0
    Call ${UN}TgFind
    ${If} $TgPos == -1
        Goto tg_bad
    ${EndIf}
    StrCpy $R2 $TESTROOT 1 -1
    ${If} $R2 == "\"
        Goto tg_bad
    ${EndIf}
    StrCpy $TgHay $TESTROOT
    !insertmacro TgLook "~" "${UN}"    ; a short (8.3) name would hide which folder is meant
    ${If} $TgPos != -1
        Goto tg_bad
    ${EndIf}
    !insertmacro TgLook "*" "${UN}"
    ${If} $TgPos != -1
        Goto tg_bad
    ${EndIf}
    !insertmacro TgLook "?" "${UN}"
    ${If} $TgPos != -1
        Goto tg_bad
    ${EndIf}
    StrCpy $R7 $TESTROOT
    Call ${UN}TgRefuseUnlessPlain

    ; The real install (what Windows' Apps list says), the usual install folder, and the places no test belongs in. The desktop is here because a test
    ; with /TESTREG writes to <folder>\Desktop.
    ReadRegStr $R6 HKCU "${MP_REGKEY}" "InstallLocation"
    ClearErrors
    StrCpy $R2 $R6 1
    ${If} $R2 == `"`
        StrCpy $R6 $R6 -1 1
    ${EndIf}
    !insertmacro TgClearOf "$R6" "${UN}"
    !insertmacro TgClearOf "$LOCALAPPDATA\Programs\${MP_NAME}" "${UN}"
    !insertmacro TgClearOf "$APPDATA" "${UN}"
    !insertmacro TgClearOf "$PROGRAMFILES32" "${UN}"
    !insertmacro TgClearOf "$PROGRAMFILES64" "${UN}"
    !insertmacro TgClearOf "$WINDIR" "${UN}"
    !insertmacro TgClearOf "$DESKTOP" "${UN}"

    ; Any other ModPacer install, listed or not: the folder, or a folder above it, holds ModPacer.
    StrCpy $R6 $TESTROOT
    tgown_loop:
        IfFileExists "$R6\${MP_EXE}" tg_bad
        IfFileExists "$R6\${MP_MARKER}" tg_bad
        tgown_cut:
            StrCpy $R4 $R6 1 -1
            StrCpy $R6 $R6 -1
            StrCmp $R6 "" tgown_done
            StrCmp $R4 "\" 0 tgown_cut
        StrLen $R5 $R6
        IntCmp $R5 3 tgown_loop tgown_done tgown_loop
    tgown_done:
    StrCpy $R7 "$TESTROOT\install"
    Call ${UN}TgRefuseLinks
    Return
    tg_bad:
    !insertmacro TgRefuse
FunctionEnd

; Sets $TESTROOT and $TESTREG (both empty on an ordinary run), or quits with exit code ${TG_EXIT}.
Function ${UN}ReadTestSwitches
    StrCpy $TESTROOT ""
    StrCpy $TESTREG ""
    System::Call 'kernel32::GetCommandLineW() p .r0'
    System::Call 'shlwapi::PathGetArgsW(p r0) p .r1'
    System::Call 'kernel32::lstrlenW(p r1) i .r4'
    StrCpy $3 ""
    ${If} $4 > 0
        System::Call 'kernel32::lstrcpynW(w .r3, p r1, i ${TG_MAXLINE}) p'
    ${EndIf}
    StrCpy $R9 $4                      ; the whole length, however long
    StrCpy $TgLine " $3"
    Call ${UN}TgHasTestWords
    ; and over the whole line, past what fits in an NSIS string
    System::Call 'shlwapi::StrStrIW(p r1, w "/TEST") p .r2'
    ${If} $2 != 0
        StrCpy $TgFound 1
    ${EndIf}
    System::Call 'shlwapi::StrStrIW(p r1, w "TESTROOT=") p .r2'
    ${If} $2 != 0
        StrCpy $TgFound 1
    ${EndIf}
    System::Call 'shlwapi::StrStrIW(p r1, w "TESTREG=") p .r2'
    ${If} $2 != 0
        StrCpy $TgFound 1
    ${EndIf}
    ${If} $TgFound != 1
        Return                         ; an ordinary run
    ${EndIf}
    ${If} $R9 >= ${TG_MAXLINE}
        !insertmacro TgRefuse
    ${EndIf}
    StrCpy $TgLine "$TgLine "
    StrCpy $TgNeedle "/TESTROOT="
    Call ${UN}TgTake
    ${If} $TgState != 1
        !insertmacro TgRefuse          ; includes /TESTREG on its own
    ${EndIf}
    StrCpy $TESTROOT $TgValue
    StrCpy $TgNeedle "/TESTREG="
    Call ${UN}TgTake
    ${If} $TgState == 2
        !insertmacro TgRefuse
    ${EndIf}
    ${If} $TgState == 1
        StrCpy $TESTREG $TgValue
        StrCpy $R2 $TESTREG 21
        ${If} $R2 S!= "Software\ModPacerTest"
            !insertmacro TgRefuse
        ${EndIf}
    ${EndIf}
    ; nothing else may look like a test switch: a second one, a mis-cased one, a broken /TESTREG
    Call ${UN}TgHasTestWords
    ${If} $TgFound == 1
        !insertmacro TgRefuse
    ${EndIf}
    Call ${UN}TgCheckFolder
FunctionEnd

!macroend

!insertmacro TestSwitchGuardFunctions ""
!insertmacro TestSwitchGuardFunctions "un."

; A test uninstall removes files from $INSTDIR (where the uninstaller sits, or _?=), so that must be inside <scratch>\install as well.
Function un.TgCheckUninstallFolder
    StrCpy $R7 $INSTDIR
    StrCpy $R2 $R7 1 -1
    ${If} $R2 == "\"
        StrCpy $R7 $R7 -1
    ${EndIf}
    Call un.TgRefuseUnlessPlain
    StrCpy $R2 "$R7\"
    StrCpy $R3 "$TESTROOT\install\"
    StrLen $R4 $R3
    StrCpy $R5 $R2 $R4
    ${If} $R5 != $R3
        !insertmacro TgRefuse
    ${EndIf}
    Call un.TgRefuseLinks
FunctionEnd
