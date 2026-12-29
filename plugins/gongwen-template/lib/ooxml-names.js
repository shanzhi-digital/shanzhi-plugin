// Office 文件格式（ECMA-376 和微软的扩展）里规定的名字，由架构文件整理而来。判断母版里的一个名字、一个值是不是格式本身的，只查这里。

// 元素名，按前缀分。会夹带别的内容的（控件、批注、修订、嵌入对象、数据绑定）不收。
export const elements = {
  w:`
    abstractNum abstractNumId active activeRecord addressFieldName adjustLineHeightInTable adjustRightInd alias aliases alignBordersAndEdges alignTablesRowByRow allowPNG allowSpaceOfSameStyleInTable
    altName alwaysMergeEmptyNamespace alwaysShowPlaceholderText applyBreakingRules attr autoCaption autoCaptions autoFormatOverride autoHyphenation autoRedefine autoSpaceDE autoSpaceDN autoSpaceLikeWord95
    autofitToFirstFixedWidthCell b bCs balanceSingleByteDoubleByteWidth bar basedOn bdo bdr behavior behaviors between bibliography bidi bidiVisual blockQuote body bodyDiv bookFoldPrinting
    bookFoldPrintingSheets bookFoldRevPrinting bookmarkEnd bookmarkStart bordersDoNotSurroundFooter bordersDoNotSurroundHeader bottom br cachedColBalance calcOnExit calendar cantSplit caps caption
    captions category cellDel cellIns cellMerge characterSpacingControl charset checkBox checkErrors checked citation clickAndTypeStyle clrSchemeMapping cnfStyle col colDelim color cols column comboBox
    compat compatSetting consecutiveHyphenLimit contentPart contextualSpacing continuationSeparator convMailMergeEsc cr cs dataSource dataType date dateFormat dayLong dayShort ddList decimalSymbol default
    defaultTabStop defaultTableStyle description destination dir dirty displayBackgroundShape displayHangulFixedWidth displayHorizontalDrawingGridEvery displayVerticalDrawingGridEvery
    doNotAutoCompressPictures doNotAutofitConstrainedTables doNotBreakConstrainedForcedTable doNotBreakWrappedTables doNotDemarcateInvalidXml doNotDisplayPageBoundaries doNotEmbedSmartTags
    doNotExpandShiftReturn doNotHyphenateCaps doNotIncludeSubdocsInStats doNotLeaveBackslashAlone doNotOrganizeInFolder doNotRelyOnCSS doNotSaveAsSingleFile doNotShadeFormData doNotSnapToGridInCell
    doNotSuppressBlankLines doNotSuppressIndentation doNotSuppressParagraphBorders doNotTrackFormatting doNotTrackMoves doNotUseEastAsianBreakRules doNotUseHTMLParagraphAutoSpacing
    doNotUseIndentAsNumberingTabStop doNotUseLongFileNames doNotUseMarginsForDrawingGridOrigin doNotValidateAgainstSchema doNotVertAlignCellWithSp doNotVertAlignInTxbx doNotWrapTextWithPunct docDefaults
    docGrid document documentProtection documentType drawing drawingGridHorizontalOrigin drawingGridHorizontalSpacing drawingGridVerticalOrigin drawingGridVerticalSpacing dropDownList dstrike
    dynamicAddress eastAsianLayout effect em embedBold embedBoldItalic embedItalic embedRegular embedSystemFonts embedTrueTypeFonts emboss enabled encoding end endnote endnotePr endnoteRef
    endnoteReference endnotes entryMacro equation evenAndOddHeaders exitMacro fHdr family ffData fieldMapData fitText flatBorders fldChar fldData fldSimple font fonts footerReference footnote
    footnoteLayoutLikeWW8 footnotePr footnoteRef footnoteReference footnotes forceUpgrade forgetLastTabAlignment formProt format formsDesign framePr ftr gallery glossaryDocument gridAfter gridBefore
    gridCol gridSpan group growAutofit guid gutterAtTop hMerge hdr hdrShapeDefaults header headerReference headers helpText hidden hideGrammaticalErrors hideMark hideSpellingErrors highlight hps
    hpsBaseText hpsRaise hyperlink hyphenationZone i iCs id ignoreMixedContent ilvl imprint ind insideH insideV instrText isLgl jc keepLines keepNext kern kinsoku label lang lastRenderedPageBreak
    latentStyles layoutRawTableWidth layoutTableRowsApart left legacy lid lineWrapLikeWord6 link linkStyles linkToQuery linkedToFile listEntry listItem listSeparator lnNumType lock locked longDesc
    lsdException lvl lvlJc lvlOverride lvlPicBulletId lvlRestart lvlText mainDocumentType marBottom marH marLeft marRight marTop marW matchSrc maxLength mirrorIndents mirrorMargins monthLong monthShort
    multiLevelType mwSmallCaps name next noBorder noBreakHyphen noColumnBalance noEndnote noExtraLineSpacing noLeading noLineBreaksAfter noLineBreaksBefore noProof noPunctuationKerning noResizeAllowed
    noSpaceRaiseLower noTabHangInd noWrap notTrueType nsid num numFmt numId numIdMacAtCleanup numPicBullet numPr numRestart numStart numStyleLink numbering oMath objectEmbed objectLink odso
    optimizeForBrowser outline outlineLvl overflowPunct p pBdr pPr pPrDefault pStyle pageBreakBefore panose1 paperSrc personal personalCompose personalReply pgBorders pgMar pgNum pgNumType pgSz pict
    picture pitch pixelsPerInch pos position printBodyTextBeforeHeader printColBlack printFormsData printFractionalCharacterWidth printPostScriptOverText printTwoOnOne proofErr proofState ptab qFormat r
    rFonts rPr rPrDefault rStyle readModeInkLockDown relyOnVML removeDateAndTime removePersonalInformation result revisionView richText right rsid rsidRoot rsids rt rtl rtlGutter ruby rubyAlign rubyBase
    rubyPr saveFormsData saveInvalidXml savePreviewPicture saveSmartTagsAsXml saveSubsetFonts saveThroughXslt saveXmlDataOnly scrollbar sectPr selectFldWithFirstOrLastChar semiHidden separator settings
    shadow shapeDefaults shapeLayoutLikeWW8 shd showBreaksInFrames showEnvelope showXMLTags showingPlcHdr sig size sizeAuto smallCaps snapToGrid softHyphen spaceForUL spacing spacingInWholePoints
    specVanish splitPgBreakAndParaMark src start startOverride statusText storeMappedDataAs strictFirstAndLastChars strike style styleLink styleLockQFSet styleLockTheme stylePaneFormatFilter
    stylePaneSortMethod styles subFontBySize suff summaryLength suppressAutoHyphens suppressBottomSpacing suppressLineNumbers suppressOverlap suppressSpBfAfterPgBrk suppressSpacingAtTopOfPage
    suppressTopSpacing suppressTopSpacingWP swapBordersFacingPages sym sz szCs t tab tabIndex table tabs tag targetScreenSz tbl tblBorders tblCaption tblCellMar tblCellSpacing tblDescription tblGrid
    tblHeader tblInd tblLayout tblLook tblOverlap tblPr tblPrEx tblStyle tblStyleColBandSize tblStylePr tblStyleRowBandSize tblW tblpPr tc tcBorders tcFitText tcMar tcPr tcW temporary text textAlignment
    textDirection textInput textboxTightWrap themeFontLang title titlePg tl2br tmpl top topLinePunct tr tr2bl trHeight trPr trackRevisions truncateFontHeightsLikeWP6 txbxContent type types u uiPriority
    ulTrailSpace underlineTabInNumList unhideWhenUsed uniqueTag updateFields useAltKinsokuLineBreakRules useAnsiKerningPairs useFELayout useNormalStyleForList usePrinterMetrics
    useSingleBorderforContiguousCells useWord2002TableStyleRules useWord97LineBreakRules useXSLTWhenSaving vAlign vMerge vanish vertAlign view viewMergedData w wAfter wBefore webHidden webSettings
    widowControl wordWrap wpJustification wpSpaceWidth wrapTrailSpaces writeProtection yearLong yearShort zoom woUserID`,
  a:`
    accent1 accent2 accent3 accent4 accent5 accent6 ahLst ahPolar ahXY alpha alphaBiLevel alphaCeiling alphaFloor alphaInv alphaMod alphaModFix alphaOff alphaOutset alphaRepl anchor arcTo audioCd
    audioFile avLst backdrop band1H band1V band2H band2V bevel bevelB bevelT bgClr bgFillStyleLst biLevel bldChart bldDgm blend blip blipFill blue blueMod blueOff blur bodyPr bottom br buAutoNum buBlip
    buChar buClr buClrTx buFont buFontTx buNone buSzPct buSzPts buSzTx cNvCxnSpPr cNvGraphicFramePr cNvGrpSpPr cNvPicPr cNvPr cNvSpPr camera cell3D chExt chOff chart close clrChange clrFrom clrMap clrRepl
    clrScheme clrTo comp cont contourClr cpLocks cs cubicBezTo custClr custClrLst custDash custGeom cxn cxnLst cxnSp cxnSpLocks defPPr defRPr dgm dk1 dk2 ds duotone ea effect effectDag effectLst effectRef
    effectStyle effectStyleLst end endCxn endParaRPr ext extLst extraClrScheme extraClrSchemeLst extrusionClr fgClr fill fillOverlay fillRect fillRef fillStyleLst fillToRect firstCol firstRow flatTx fld
    fmtScheme folHlink font fontRef fontScheme gamma gd gdLst glow gradFill graphic graphicData graphicFrame graphicFrameLocks gray grayscl green greenMod greenOff gridCol grpFill grpSp grpSpLocks grpSpPr
    gs gsLst headEnd header headers highlight hlink hlinkClick hlinkHover hlinkMouseOver hsl hslClr hue hueMod hueOff innerShdw insideH insideV inv invGamma lastCol lastRow latin left lightRig lin ln lnB
    lnBlToTr lnDef lnL lnR lnRef lnSpc lnStyleLst lnT lnTlToBr lnTo lstStyle lt1 lt2 lum lumMod lumOff lvl1pPr lvl2pPr lvl3pPr lvl4pPr lvl5pPr lvl6pPr lvl7pPr lvl8pPr lvl9pPr majorFont masterClrMapping
    minorFont miter moveTo neCell noAutofit noFill norm normAutofit nvCxnSpPr nvGraphicFramePr nvGrpSpPr nvPicPr nvSpPr nwCell objectDefaults off outerShdw overrideClrMapping p pPr path pathLst pattFill
    pic picLocks pos prstClr prstDash prstGeom prstShdw prstTxWarp pt quadBezTo quickTimeFile r rPr rect red redMod redOff reflection relOff right rot round rtl sat satMod satOff scene3d schemeClr
    scrgbClr seCell shade snd softEdge solidFill sp sp3d spAutoFit spDef spLocks spPr spcAft spcBef spcPct spcPts srcRect srgbClr st stCxn stretch style swCell sx sy sym sysClr t tab tabLst tableStyle
    tableStyleId tailEnd tbl tblBg tblGrid tblPr tblStyle tblStyleLst tc tcBdr tcPr tcStyle tcTxStyle theme themeElements themeManager themeOverride tile tileRect tint tl2br top tr tr2bl txBody txDef txSp
    uFill uFillTx uLn uLnTx up useSpRect videoFile wavAudioFile wholeTbl xfrm`,
  wp:`
    align anchor bg bodyPr cNvCnPr cNvContentPartPr cNvFrPr cNvGraphicFramePr cNvGrpSpPr cNvPr cNvSpPr contentPart docPr effectExtent extLst extent graphicFrame grpSp grpSpPr inline lineTo linkedTxbx
    nvContentPartPr posOffset positionH positionV simplePos spPr start style txbx txbxContent wgp whole wpc wrapNone wrapPolygon wrapSquare wrapThrough wrapTight wrapTopAndBottom wsp xfrm`,
  pic:`
    blipFill cNvPicPr cNvPr nvPicPr pic spPr`,
  v:`
    arc background curve f fill formulas group h handles image imagedata line oval path polyline rect roundrect shadow shape shapetype stroke textbox textpath`,
  o:`
    FieldCodes LinkType LockedField bottom callout clippath colormenu colormru column complex diagram entry equationxml extrusion fill idmap left lock proxy r regrouptable rel relationtable right rules
    shapedefaults shapelayout skew top`,
  w10:`
    anchorlock borderbottom borderleft borderright bordertop wrap`,
  w14:`
    alpha bevel bevelB bevelT camera checkbox checked checkedState cntxtAlts conflictDel conflictIns conflictMode contourClr customXmlConflictDelRangeEnd customXmlConflictDelRangeStart
    customXmlConflictInsRangeEnd customXmlConflictInsRangeStart defaultImageDpi discardImageEditingData docId entityPicker extrusionClr fillToRect glow gradFill gs gsLst hueMod ligatures lightRig lin lum
    lumMod lumOff miter noFill numForm numSpacing path props3d prstDash reflection rot round sat satMod satOff scene3d schemeClr shade shadow solidFill srgbClr styleSet stylisticSets textFill textOutline
    tint uncheckedState cntxtalts`,
  w15:`
    collapsed footnoteColumns`,
  wp14:`
    sizeRelH sizeRelV pctWidth pctHeight pctPosHOffset pctPosVOffset`,
  wps:`
    wsp cNvPr cNvSpPr cNvCnPr spPr style txbx linkedTxbx bodyPr`,
  wpg:`
    wgp grpSp cNvPr cNvGrpSpPr cNvFrPr grpSpPr graphicFrame xfrm`,
  wpc:`
    wpc bg whole`,
  mc:`
    AlternateContent Choice Fallback`,
  asvg:`
    svgBlip`,
  a14:`
    useLocalDpi hiddenFill hiddenLine hiddenEffects shadowObscured`
};

// 属性名。plain 是不带前缀的。记着作者、说明、网址、修订编号的不收。
export const attributes = {
  w:`
    abstractNumId accent1 accent2 accent3 accent4 accent5 accent6 actualPg after afterAutospacing afterLines algIdExt algIdExtSource algorithmName alignment all allStyles alternateStyleNames anchor
    anchorLock appName ascii asciiTheme before beforeAutospacing beforeLines bg1 bg2 bidi bottom bottomFromText caption chapNum chapSep chapStyle char charSpace characterSet checkStyle clear
    clearFormatting code colFirst colLast color combine combineBrackets comments conformance count countBy cryptAlgorithmClass cryptAlgorithmSid cryptAlgorithmType cryptProvider cryptProviderType
    cryptProviderTypeExt cryptProviderTypeExtSource cryptSpinCount cs csb0 csb1 cstheme customMarkFollows customStyle customStyles decorated defLockedState defQFormat defSemiHidden defUIPriority
    defUnhideWhenUsed default directFormattingOnNumbering directFormattingOnParagraphs directFormattingOnRuns directFormattingOnTables dirty displacedByCustomXml display displayText distance dllVersion
    docLocation drawAspect dropCap dxaOrig dyaOrig eastAsia eastAsiaTheme edit element end endChars enforcement equalWidth evenHBand evenVBand fieldCodes fill first firstColumn firstLine firstLineChars
    firstRow firstRowFirstColumn firstRowLastColumn fldCharType fldLock fmt followedHyperlink font fontKey fontSz footer format formatting frame fullDate grammar gutter h hAnchor hAnsi hAnsiTheme hRule
    hSpace hanging hangingChars hash hashValue header heading headingStyles hint history horzAnchor hyperlink id ilvl inkAnnotations insDel instr lang lastColumn lastRow lastRowFirstColumn
    lastRowLastColumn lastValue latentStyles leader left leftChars leftFromText legacy legacyIndent legacySpace line linePitch lineRule lines locked lockedField markup multiLine name namespaceuri nlCheck
    noHBand noLabel noVBand null num numFmt numId numPicBulletId numberingStyles oddHBand oddVBand offsetFrom orient original other percent pos prefixMappings progId qFormat recommended relativeTo restart
    right rightChars rightFromText salt saltValue semiHidden sep shadow shapeId shapeid solutionID space spelling spinCount start startChars storeItemID styleId stylesInUse subsetted sz t1 t2 tableStyles
    tblpX tblpXSpec tblpY tblpYSpec tentative tgtFrame themeColor themeFill themeFillShade themeFillTint themeShade themeTint top top3HeadingStyles topFromText type uiPriority unhideWhenUsed updateMode
    uri url usb0 usb1 usb2 usb3 vAnchor vMerge vMergeOrig vSpace val value vendorID vert vertAnchor vertCompress visibleStyles w wrap x xAlign xpath y yAlign zOrder`,
  w14:`
    algn ang b blurRad cap cmpd contourW dir dist endA endPos extrusionH fadeDir font h id kx ky l lat lim lon noSpellErr path pos prst prstMaterial r rad rev rig scaled stA stPos sx sy t val w`,
  w15:`
    done paraIdParent providerId restartNumberingAfterBreak userId val`,
  o:`
    DrawAspect ObjectID ProgID ShapeID Type UpdateMode accentbar addlxml adjusthandles allowcomments allowincell allowoverlap angle annotation aspectratio autoformat autolayout autorotationcenter
    backdepth borderbottomcolor borderleftcolor borderrightcolor bordertopcolor brightness bullet button bwmode bwnormal bwpure clip cliptowrap color color2 colormode colors connectangles connectloc
    connectlocs connectortype connecttype constrainbounds contentType cropping dashstyle data detectmouseclick dgmbasetextscale dgmfontsize dgmlayout dgmlayoutmru dgmnodekind dgmscalex dgmscaley dgmstyle
    diffusity distance doubleclicknotify drop dropauto edge end endarrow endarrowlength endarrowwidth endcap extrusioncolor extrusionok facet fill fillcolor filltype forcedash foredepth gap grouping how
    hr hralign hrnoshade hrpct hrstd i id idcntr iddest idref idsrc imagealignshape imageaspect imagesize insetmode insetpen issignatureline joinstyle length lengthspecified lightface lightharsh
    lightharsh2 lightlevel lightlevel2 lightposition lightposition2 linestyle lockrotationcenter master matrix metal minusx minusy miterlimit movie new offset old ole oleicon oleid on oned opacity
    opacity2 orientation orientationangle origin plane position preferrelative provid regroupid relid render reverse rotation rotationangle rotationcenter selection shadowcolor shapetype shininess
    showsigndate signinginstructions signinginstructionsset sigprovurl singleclick skewamt skewangle specularity spidmax spt start startarrow startarrowlength startarrowwidth stroke strokecolor style
    suggestedsigner suggestedsigner2 suggestedsigneremail tablelimits tableproperties targetscreensize text textborder type ungrouping userdrawn userhidden v verticies viewpoint viewpointorigin weight
    wrapcoords`,
  r:`
    blip bottomLeft bottomRight cs dm embed href id link lo pict qs topLeft topRight`,
  v:`
    ext`,
  plain:`
    DrawAspect ObjectID ProgID Requires ShapeID Type UpdateMode a accent1 accent2 accent3 accent4 accent5 accent6 accentbar action addlxml adj adjusthandles algn alignshape allowOverlap allowcomments
    allowincell allowoverlap altLang amt anchor anchorCtr anchorx anchory ang angle animBg annotation arcsize arrowok aspect aspectratio autoformat autolayout autorotationcenter b bIns backdepth bandCol
    bandRow baseline behindDoc bg1 bg2 bilevel blacklevel bld bldStep blend blurRad bmk borderbottomcolor borderleftcolor borderrightcolor bordertopcolor bright brightness bullet button bwMode bwmode
    bwnormal bwpure cap categoryIdx char charset chromakey clip cliptowrap cmpd color color2 colormode colors compatLnSpc connectangles connectloc connectlocs connectortype connecttype constrainbounds
    contentType contourW contrast control1 control2 coordorigin coordsize cropbottom cropleft cropping cropright croptop cstate cx cy d dashstyle data def defTabSz detectmouseclick dgmbasetextscale
    dgmfontsize dgmlayout dgmlayoutmru dgmnodekind dgmscalex dgmscaley dgmstyle diffusity dir dirty dist distB distL distR distT distance doubleclicknotify dpi drop dropauto dx dy dz eaLnBrk edge editas
    edited embosscolor end endA endAngle endPos endSnd endarrow endarrowlength endarrowwidth endcap eqn equationxml err ext extrusionH extrusionOk extrusioncolor extrusionok facet fadeDir fill fillcolor
    filled fillok filltype firstCol firstRow fitpath fitshape flip flipH flipV fmla focus focusposition focussize folHlink fontAlgn fontScale forceAA forcedash foredepth fov from fromWordArt g gain gamma
    gap gdRefAng gdRefR gdRefX gdRefY gradientshapeok grayscale gridSpan grouping grow h hMerge hR hangingPunct hidden highlightClick history hlink horzOverflow how hr hralign hrnoshade hrpct hrstd hue i
    id idcntr iddest idref idsrc idx imagealignshape imageaspect imagesize indent inset insetmode insetpen insetpenok invalidUrl invx invy isComment issignatureline joinstyle kern kumimoji kx ky l lIns
    lang lastClr lastCol lastRow lat latinLnBrk layoutInCell len length lengthspecified lightface lightharsh lightharsh2 lightlevel lightlevel2 lightposition lightposition2 lim limo linestyle
    lnSpcReduction locked lockrotationcenter lon lum lvl map marB marL marR marT master matrix maxAng maxR maxX maxY metal method minAng minR minX minY minusx minusy miterlimit movie n name new
    noAdjustHandles noChangeArrowheads noChangeAspect noChangeShapeType noCrop noDrilldown noEditPoints noGrp noMove noProof noResize noRot noSelect noTextEdit noUngrp normalEastAsianFlow normalizeH
    numCol obscured offset offset2 old ole oleicon oleid on oned opacity opacity2 orientation orientationangle origin panose path pitchFamily plane points polar pos position preferRelativeResize
    preferrelative print provid prst prstMaterial r rIns rad radiusrange recolor recolortarget ref regroupid relativeFrom relativeHeight relid render rev reverse rig rot rotWithShape rotate rotation
    rotationangle rotationcenter rowSpan rtl rtlCol sat scaled script selection seq seriesIdx shadow shadowcolor shadowok shapetype shininess showsigndate side signinginstructions signinginstructionsset
    sigprovurl simplePos singleclick size skewamt skewangle smtClean smtId sp spc spcCol spcFirstLastPara specularity spidmax spt stA stAng stPos start startAngle startAt startarrow startarrowlength
    startarrowwidth strike stroke strokecolor stroked strokeok strokeweight style styleId styleName suggestedsigner suggestedsigner2 suggestedsigneremail swAng switch sx sy sz t tIns tablelimits
    tableproperties targetscreensize text textborder textboxrect textpathok tgtFrame thresh time to track trim tx tx1 tx2 txBox ty type typeface u ungrouping upright uri useA userdrawn userhidden v vMerge
    val vert vertOverflow verticies viewpoint viewpointorigin w wR weight width wrap wrapText wrapcoords x xrange xscale y yrange z zoom`
};

// 规定好的取值，各处合在一起。
export const choices = `
  black blue cyan green magenta red yellow white darkBlue darkCyan darkGreen darkMagenta darkRed darkYellow darkGray lightGray none auto single words double thick dotted dottedHeavy dash dashedHeavy
  dashLong dashLongHeavy dotDash dashDotHeavy dotDotDash dashDotDotHeavy wave wavyHeavy wavyDouble blinkBackground lights antsBlack antsRed shimmer sparkle nil dashed triple thinThickSmallGap
  thickThinSmallGap thinThickThinSmallGap thinThickMediumGap thickThinMediumGap thinThickThinMediumGap thinThickLargeGap thickThinLargeGap thinThickThinLargeGap doubleWave dashSmallGap dashDotStroked
  threeDEmboss threeDEngrave outset inset apples archedScallops babyPacifier babyRattle balloons3Colors balloonsHotAir basicBlackDashes basicBlackDots basicBlackSquares basicThinLines basicWhiteDashes
  basicWhiteDots basicWhiteSquares basicWideInline basicWideMidline basicWideOutline bats birds birdsFlight cabins cakeSlice candyCorn celticKnotwork certificateBanner chainLink champagneBottle
  checkedBarBlack checkedBarColor checkered christmasTree circlesLines circlesRectangles classicalWave clocks compass confetti confettiGrays confettiOutline confettiStreamers confettiWhite
  cornerTriangles couponCutoutDashes couponCutoutDots crazyMaze creaturesButterfly creaturesFish creaturesInsects creaturesLadyBug crossStitch cup decoArch decoArchColor decoBlocks diamondsGray doubleD
  doubleDiamonds earth1 earth2 earth3 eclipsingSquares1 eclipsingSquares2 eggsBlack fans film firecrackers flowersBlockPrint flowersDaisies flowersModern1 flowersModern2 flowersPansy flowersRedRose
  flowersRoses flowersTeacup flowersTiny gems gingerbreadMan gradient handmade1 handmade2 heartBalloon heartGray hearts heebieJeebies holly houseFunky hypnotic iceCreamCones lightBulb lightning1
  lightning2 mapPins mapleLeaf mapleMuffins marquee marqueeToothed moons mosaic musicNotes northwest ovals packages palmsBlack palmsColor paperClips papyrus partyFavor partyGlass pencils people
  peopleWaving peopleHats poinsettias postageStamp pumpkin1 pushPinNote2 pushPinNote1 pyramids pyramidsAbove quadrants rings safari sawtooth sawtoothGray scaredCat seattle shadowedSquares sharksTeeth
  shorebirdTracks skyrocket snowflakeFancy snowflakes sombrero southwest stars starsTop stars3d starsBlack starsShadowed sun swirligig tornPaper tornPaperBlack trees triangleParty triangles triangle1
  triangle2 triangleCircle1 triangleCircle2 shapes1 shapes2 twistedLines1 twistedLines2 vine waveline weavingAngles weavingBraid weavingRibbon weavingStrips whiteFlowers woodwork xIllusions
  zanyTriangles zigZag zigZagStitch custom clear solid horzStripe vertStripe reverseDiagStripe diagStripe horzCross diagCross thinHorzStripe thinVertStripe thinReverseDiagStripe thinDiagStripe
  thinHorzCross thinDiagCross pct5 pct10 pct12 pct15 pct20 pct25 pct30 pct35 pct37 pct40 pct45 pct50 pct55 pct60 pct62 pct65 pct70 pct75 pct80 pct85 pct87 pct90 pct95 dot comma circle underDot round
  square angle curly exact atLeast notBeside around tight through text margin page drop start center end decimal bar num left right hyphen underscore heavy middleDot both mediumKashida distribute numTab
  highKashida lowKashida thaiDistribute print outline masterPages normal web fullPage bestFit textFit clean dirty readOnly comments trackedChanges forms catalog envelopes mailingLabels formLetters email
  fax newDocument printer null dbColumn tb rl lr tbV rlV lrV btLr lrTb lrTbV tbLrV tbRl tbRlV top baseline bottom next prev cont rest allLines firstAndLastLine firstLineOnly lastLineOnly content icon
  always onCall begin separate autoText regular number date currentTime currentDate calculated nextPage nextColumn continuous evenPage oddPage upperRoman lowerRoman upperLetter lowerLetter ordinal
  cardinalText ordinalText hex chicago ideographDigital japaneseCounting aiueo iroha decimalFullWidth decimalHalfWidth japaneseLegal japaneseDigitalTenThousand decimalEnclosedCircle decimalFullWidth2
  aiueoFullWidth irohaFullWidth decimalZero bullet ganada chosung decimalEnclosedFullstop decimalEnclosedParen decimalEnclosedCircleChinese ideographEnclosedCircle ideographTraditional ideographZodiac
  ideographZodiacTraditional taiwaneseCounting ideographLegalTraditional taiwaneseCountingThousand taiwaneseDigital chineseCounting chineseLegalSimplified chineseCountingThousand koreanDigital
  koreanCounting koreanLegal koreanDigital2 vietnameseCounting russianLower russianUpper numberInDash hebrew1 hebrew2 arabicAlpha arabicAbjad hindiVowels hindiConsonants hindiNumbers hindiCounting
  thaiLetters thaiNumbers thaiCounting bahtText dollarText portrait landscape front back allPages firstPage notFirstPage period colon emDash enDash newPage newSection default lines linesAndChars
  snapToChars even first separator continuationSeparator continuationNotice column textWrapping all indent spellStart spellEnd gramStart gramEnd everyone administrators contributors editors owners
  current eastAsia majorEastAsia majorBidi majorAscii majorHAnsi minorEastAsia minorBidi minorAscii minorHAnsi distributeLetter distributeSpace rightVertical sdtLocked contentLocked unlocked
  sdtContentLocked dateTime ltr rtl pct dxa continue restart fixed autofit never overlap pageBottom beneathText sectEnd docEnd eachSect eachPage database addressBook document1 document2 native legacy
  master 544x376 640x480 720x512 800x600 1024x768 1152x882 1152x900 1280x1024 1600x1200 1800x1440 1920x1200 doNotCompress compressPunctuation compressPunctuationAndJapaneseKana dark1 light1 dark2 light2
  accent1 accent2 accent3 accent4 accent5 accent6 hyperlink followedHyperlink name priority font basedOn type on off rows cols tab space nothing singleLevel multilevel hybridMultilevel wholeTable
  firstRow lastRow firstCol lastCol band1Vert band2Vert band1Horz band2Horz neCell nwCell seCell swCell paragraph character table numbering decorative modern roman script swiss variable background1
  text1 background2 text2 p pg autoExp toolbar speller formFld bbPlcHdr placeholder any docParts coverPg eq ftrs hdrs pgNum tbls watermarks autoTxt txtBox pgNumT pgNumB pgNumMargins tblOfContents bib
  custQuickParts custCoverPg custEq custFtrs custHdrs custPgNum custTbls custWatermarks custAutoTxt custTxtBox custPgNumT custPgNumB custPgNumMargins custTblOfContents custBib custom1 custom2 custom3
  custom4 custom5 above below bothSides largest inside outside leftMargin rightMargin insideMargin outsideMargin line topMargin bottomMargin major minor dk1 lt1 dk2 lt2 hlink folHlink scrollBar
  background activeCaption inactiveCaption menu window windowFrame menuText windowText captionText activeBorder inactiveBorder appWorkspace highlight highlightText btnFace btnShadow grayText btnText
  inactiveCaptionText btnHighlight 3dDkShadow 3dLight infoText infoBk hotLight gradientActiveCaption gradientInactiveCaption menuHighlight menuBar bg1 tx1 bg2 tx2 phClr aliceBlue antiqueWhite aqua
  aquamarine azure beige bisque blanchedAlmond blueViolet brown burlyWood cadetBlue chartreuse chocolate coral cornflowerBlue cornsilk crimson darkGoldenrod darkGrey darkKhaki darkOliveGreen darkOrange
  darkOrchid darkSalmon darkSeaGreen darkSlateBlue darkSlateGray darkSlateGrey darkTurquoise darkViolet dkBlue dkCyan dkGoldenrod dkGray dkGrey dkGreen dkKhaki dkMagenta dkOliveGreen dkOrange dkOrchid
  dkRed dkSalmon dkSeaGreen dkSlateBlue dkSlateGray dkSlateGrey dkTurquoise dkViolet deepPink deepSkyBlue dimGray dimGrey dodgerBlue firebrick floralWhite forestGreen fuchsia gainsboro ghostWhite gold
  goldenrod gray grey greenYellow honeydew hotPink indianRed indigo ivory khaki lavender lavenderBlush lawnGreen lemonChiffon lightBlue lightCoral lightCyan lightGoldenrodYellow lightGrey lightGreen
  lightPink lightSalmon lightSeaGreen lightSkyBlue lightSlateGray lightSlateGrey lightSteelBlue lightYellow ltBlue ltCoral ltCyan ltGoldenrodYellow ltGray ltGrey ltGreen ltPink ltSalmon ltSeaGreen
  ltSkyBlue ltSlateGray ltSlateGrey ltSteelBlue ltYellow lime limeGreen linen maroon medAquamarine medBlue medOrchid medPurple medSeaGreen medSlateBlue medSpringGreen medTurquoise medVioletRed
  mediumAquamarine mediumBlue mediumOrchid mediumPurple mediumSeaGreen mediumSlateBlue mediumSpringGreen mediumTurquoise mediumVioletRed midnightBlue mintCream mistyRose moccasin navajoWhite navy
  oldLace olive oliveDrab orange orangeRed orchid paleGoldenrod paleGreen paleTurquoise paleVioletRed papayaWhip peachPuff peru pink plum powderBlue purple rosyBrown royalBlue saddleBrown salmon
  sandyBrown seaGreen seaShell sienna silver skyBlue slateBlue slateGray slateGrey snow springGreen steelBlue tan teal thistle tomato turquoise violet wheat whiteSmoke yellowGreen tl t tr l ctr r bl b
  br clr invGray grayWhite blackGray blackWhite hidden category ptInCategory series ptInSeries allPts gridLegend sp bg allAtOnce one lvlOne lvlAtOnce seriesEl categoryEl legacyObliqueTopLeft
  legacyObliqueTop legacyObliqueTopRight legacyObliqueLeft legacyObliqueFront legacyObliqueRight legacyObliqueBottomLeft legacyObliqueBottom legacyObliqueBottomRight legacyPerspectiveTopLeft
  legacyPerspectiveTop legacyPerspectiveTopRight legacyPerspectiveLeft legacyPerspectiveFront legacyPerspectiveRight legacyPerspectiveBottomLeft legacyPerspectiveBottom legacyPerspectiveBottomRight
  orthographicFront isometricTopUp isometricTopDown isometricBottomUp isometricBottomDown isometricLeftUp isometricLeftDown isometricRightUp isometricRightDown isometricOffAxis1Left
  isometricOffAxis1Right isometricOffAxis1Top isometricOffAxis2Left isometricOffAxis2Right isometricOffAxis2Top isometricOffAxis3Left isometricOffAxis3Right isometricOffAxis3Bottom isometricOffAxis4Left
  isometricOffAxis4Right isometricOffAxis4Bottom obliqueTopLeft obliqueTop obliqueTopRight obliqueLeft obliqueRight obliqueBottomLeft obliqueBottom obliqueBottomRight perspectiveFront perspectiveLeft
  perspectiveRight perspectiveAbove perspectiveBelow perspectiveAboveLeftFacing perspectiveAboveRightFacing perspectiveContrastingLeftFacing perspectiveContrastingRightFacing perspectiveHeroicLeftFacing
  perspectiveHeroicRightFacing perspectiveHeroicExtremeLeftFacing perspectiveHeroicExtremeRightFacing perspectiveRelaxed perspectiveRelaxedModerately legacyFlat1 legacyFlat2 legacyFlat3 legacyFlat4
  legacyNormal1 legacyNormal2 legacyNormal3 legacyNormal4 legacyHarsh1 legacyHarsh2 legacyHarsh3 legacyHarsh4 threePt balanced soft harsh flood contrasting morning sunrise sunset chilly freezing flat
  twoPt glow brightRoom relaxedInset slope cross softRound convex coolSlant divot riblet hardEdge artDeco legacyMatte legacyPlastic legacyMetal legacyWireframe matte plastic metal warmMatte
  translucentPowder powder dkEdge softEdge softmetal shdw1 shdw2 shdw3 shdw4 shdw5 shdw6 shdw7 shdw8 shdw9 shdw10 shdw11 shdw12 shdw13 shdw14 shdw15 shdw16 shdw17 shdw18 shdw19 shdw20 shape rect x y xy
  screen hqprint horz vert ltHorz ltVert dkHorz dkVert narHorz narVert dashHorz dashVert dnDiag upDiag ltDnDiag ltUpDiag dkDnDiag dkUpDiag wdDnDiag wdUpDiag dashDnDiag dashUpDiag smCheck lgCheck smGrid
  lgGrid dotGrid smConfetti lgConfetti horzBrick diagBrick solidDmnd openDmnd dotDmnd plaid sphere weave shingle trellis over mult darken lighten sib tree lineInv triangle rtTriangle diamond
  parallelogram trapezoid nonIsoscelesTrapezoid pentagon hexagon heptagon octagon decagon dodecagon star4 star5 star6 star7 star8 star10 star12 star16 star24 star32 roundRect round1Rect round2SameRect
  round2DiagRect snipRoundRect snip1Rect snip2SameRect snip2DiagRect plaque ellipse teardrop homePlate chevron pieWedge pie blockArc donut noSmoking rightArrow leftArrow upArrow downArrow
  stripedRightArrow notchedRightArrow bentUpArrow leftRightArrow upDownArrow leftUpArrow leftRightUpArrow quadArrow leftArrowCallout rightArrowCallout upArrowCallout downArrowCallout
  leftRightArrowCallout upDownArrowCallout quadArrowCallout bentArrow uturnArrow circularArrow leftCircularArrow leftRightCircularArrow curvedRightArrow curvedLeftArrow curvedUpArrow curvedDownArrow
  swooshArrow cube can lightningBolt heart moon smileyFace irregularSeal1 irregularSeal2 foldedCorner bevel frame halfFrame corner chord arc leftBracket rightBracket leftBrace rightBrace bracketPair
  bracePair straightConnector1 bentConnector2 bentConnector3 bentConnector4 bentConnector5 curvedConnector2 curvedConnector3 curvedConnector4 curvedConnector5 callout1 callout2 callout3 accentCallout1
  accentCallout2 accentCallout3 borderCallout1 borderCallout2 borderCallout3 accentBorderCallout1 accentBorderCallout2 accentBorderCallout3 wedgeRectCallout wedgeRoundRectCallout wedgeEllipseCallout
  cloudCallout cloud ribbon ribbon2 ellipseRibbon ellipseRibbon2 leftRightRibbon verticalScroll horizontalScroll plus flowChartProcess flowChartDecision flowChartInputOutput flowChartPredefinedProcess
  flowChartInternalStorage flowChartDocument flowChartMultidocument flowChartTerminator flowChartPreparation flowChartManualInput flowChartManualOperation flowChartConnector flowChartPunchedCard
  flowChartPunchedTape flowChartSummingJunction flowChartOr flowChartCollate flowChartSort flowChartExtract flowChartMerge flowChartOfflineStorage flowChartOnlineStorage flowChartMagneticTape
  flowChartMagneticDisk flowChartMagneticDrum flowChartDisplay flowChartDelay flowChartAlternateProcess flowChartOffpageConnector actionButtonBlank actionButtonHome actionButtonHelp
  actionButtonInformation actionButtonForwardNext actionButtonBackPrevious actionButtonEnd actionButtonBeginning actionButtonReturn actionButtonDocument actionButtonSound actionButtonMovie gear6 gear9
  funnel mathPlus mathMinus mathMultiply mathDivide mathEqual mathNotEqual cornerTabs squareTabs plaqueTabs chartX chartStar chartPlus textNoShape textPlain textStop textTriangle textTriangleInverted
  textChevron textChevronInverted textRingInside textRingOutside textArchUp textArchDown textCircle textButton textArchUpPour textArchDownPour textCirclePour textButtonPour textCurveUp textCurveDown
  textCanUp textCanDown textWave1 textWave2 textDoubleWave1 textWave4 textInflate textDeflate textInflateBottom textDeflateBottom textInflateTop textDeflateTop textDeflateInflate
  textDeflateInflateDeflate textFadeRight textFadeLeft textFadeUp textFadeDown textSlantUp textSlantDown textCascadeUp textCascadeDown norm lightenLess darkenLess stealth oval arrow sm med lg lgDash
  dashDot lgDashDot lgDashDotDot sysDash sysDot sysDashDot sysDashDotDot rnd sq in sng dbl thickThin thinThick tri def just dist overflow ellipsis clip vert270 wordArtVert eaVert mongolianVert
  wordArtVertRtl alphaLcParenBoth alphaUcParenBoth alphaLcParenR alphaUcParenR alphaLcPeriod alphaUcPeriod arabicParenBoth arabicParenR arabicPeriod arabicPlain romanLcParenBoth romanUcParenBoth
  romanLcParenR romanUcParenR romanLcPeriod romanUcPeriod circleNumDbPlain circleNumWdBlackPlain circleNumWdWhitePlain arabicDbPeriod arabicDbPlain ea1ChsPeriod ea1ChsPlain ea1ChtPeriod ea1ChtPlain
  ea1JpnChsDbPeriod ea1JpnKorPlain ea1JpnKorPeriod arabic1Minus arabic2Minus hebrew2Minus thaiAlphaPeriod thaiAlphaParenR thaiAlphaParenBoth thaiNumPeriod thaiNumParenR thaiNumParenBoth hindiAlphaPeriod
  hindiNumPeriod hindiNumParenR hindiAlpha1Period dashHeavy dotDashHeavy dotDotDashHeavy wavy wavyDbl noStrike sngStrike dblStrike small dec justLow thaiDist base view edit backwardCompatible
  gradientRadial tile pattern linear sigma emboss perspective thinThin thickBetweenThin miter short medium long narrow wide block classic open ignore atMost canvas orgchart radial cycle stacked venn
  bullseye callout connector align middle color grayScale lightGrayscale inverseGray grayOutline highContrast hide undrawn blackTextAndLines parallel wireFrame boundingCube XY ZX YZ user straight elbow
  curved segments Embed Link Content Icon Always OnCall gradientCenter gradientUnscaled hairline dashDotDot thinThickSmall thickThinSmall thickBetweenThinSmall thinThickLarge thickThinLarge
  thickBetweenThinLarge dashedSmall HTMLOutset HTMLInset true f false topAndBottom char standard contextual historical discretional standardContextual standardHistorical contextualHistorical
  standardDiscretional contextualDiscretional historicalDiscretional standardContextualHistorical standardContextualDiscretional standardHistoricalDiscretional contextualHistoricalDiscretional lining
  oldStyle proportional tabular boundingBox tags gregorian gregorianUs gregorianMeFrench gregorianArabic hijri hebrew taiwan japan thai korea saka gregorianXlitEnglish gregorianXlitFrench hash rsaAES
  rsaFull typeAny True False superscript subscript inline strict transitional Auto`;

// Word 自带的样式名，一行里用竖线隔开。
export const builtInStyles = `
  Normal| heading 1| heading 2| heading 3| heading 4| heading 5| heading 6| heading 7| heading 8| heading 9| toc 1| toc 2| toc 3| toc 4| toc 5| toc 6| toc 7| toc 8| toc 9| caption| Title|
  Default Paragraph Font| Subtitle| Strong| Emphasis| Table Grid| Placeholder Text| No Spacing| Light Shading| Light List| Light Grid| Medium Shading 1| Medium Shading 2| Medium List 1| Medium List 2|
  Medium Grid 1| Medium Grid 2| Medium Grid 3| Dark List| Colorful Shading| Colorful List| Colorful Grid| Light Shading Accent 1| Light List Accent 1| Light Grid Accent 1| Medium Shading 1 Accent 1|
  Medium Shading 2 Accent 1| Medium List 1 Accent 1| Revision| List Paragraph| Quote| Intense Quote| Medium List 2 Accent 1| Medium Grid 1 Accent 1| Medium Grid 2 Accent 1| Medium Grid 3 Accent 1|
  Dark List Accent 1| Colorful Shading Accent 1| Colorful List Accent 1| Colorful Grid Accent 1| Light Shading Accent 2| Light List Accent 2| Light Grid Accent 2| Medium Shading 1 Accent 2|
  Medium Shading 2 Accent 2| Medium List 1 Accent 2| Medium List 2 Accent 2| Medium Grid 1 Accent 2| Medium Grid 2 Accent 2| Medium Grid 3 Accent 2| Dark List Accent 2| Colorful Shading Accent 2|
  Colorful List Accent 2| Colorful Grid Accent 2| Light Shading Accent 3| Light List Accent 3| Light Grid Accent 3| Medium Shading 1 Accent 3| Medium Shading 2 Accent 3| Medium List 1 Accent 3|
  Medium List 2 Accent 3| Medium Grid 1 Accent 3| Medium Grid 2 Accent 3| Medium Grid 3 Accent 3| Dark List Accent 3| Colorful Shading Accent 3| Colorful List Accent 3| Colorful Grid Accent 3|
  Light Shading Accent 4| Light List Accent 4| Light Grid Accent 4| Medium Shading 1 Accent 4| Medium Shading 2 Accent 4| Medium List 1 Accent 4| Medium List 2 Accent 4| Medium Grid 1 Accent 4|
  Medium Grid 2 Accent 4| Medium Grid 3 Accent 4| Dark List Accent 4| Colorful Shading Accent 4| Colorful List Accent 4| Colorful Grid Accent 4| Light Shading Accent 5| Light List Accent 5|
  Light Grid Accent 5| Medium Shading 1 Accent 5| Medium Shading 2 Accent 5| Medium List 1 Accent 5| Medium List 2 Accent 5| Medium Grid 1 Accent 5| Medium Grid 2 Accent 5| Medium Grid 3 Accent 5|
  Dark List Accent 5| Colorful Shading Accent 5| Colorful List Accent 5| Colorful Grid Accent 5| Light Shading Accent 6| Light List Accent 6| Light Grid Accent 6| Medium Shading 1 Accent 6|
  Medium Shading 2 Accent 6| Medium List 1 Accent 6| Medium List 2 Accent 6| Medium Grid 1 Accent 6| Medium Grid 2 Accent 6| Medium Grid 3 Accent 6| Dark List Accent 6| Colorful Shading Accent 6|
  Colorful List Accent 6| Colorful Grid Accent 6| Subtle Emphasis| Intense Emphasis| Subtle Reference| Intense Reference| Book Title| Bibliography| TOC Heading| index 1| index 2| index 3| index 4|
  index 5| index 6| index 7| index 8| index 9| Normal Indent| footnote text| annotation text| header| footer| index heading| table of figures| envelope address| envelope return| footnote reference|
  annotation reference| line number| page number| endnote reference| endnote text| table of authorities| macro| toa heading| List| List Bullet| List Number| List 2| List 3| List 4| List 5|
  List Bullet 2| List Bullet 3| List Bullet 4| List Bullet 5| List Number 2| List Number 3| List Number 4| List Number 5| Closing| Signature| Body Text| Body Text Indent| List Continue| List Continue 2|
  List Continue 3| List Continue 4| List Continue 5| Message Header| Salutation| Date| Body Text First Indent| Body Text First Indent 2| Note Heading| Body Text 2| Body Text 3| Body Text Indent 2|
  Body Text Indent 3| Block Text| Hyperlink| FollowedHyperlink| Document Map| Plain Text| E-mail Signature| Normal (Web)| HTML Acronym| HTML Address| HTML Cite| HTML Code| HTML Definition|
  HTML Keyboard| HTML Preformatted| HTML Sample| HTML Typewriter| HTML Variable| Normal Table| annotation subject| Table Simple 1| Table Simple 2| Table Simple 3| Table Classic 1| Table Classic 2|
  Table Classic 3| Table Classic 4| Table Colorful 1| Table Colorful 2| Table Colorful 3| Table Columns 1| Table Columns 2| Table Columns 3| Table Columns 4| Table Columns 5| Table Grid 1| Table Grid 2|
  Table Grid 3| Table Grid 4| Table Grid 5| Table Grid 6| Table Grid 7| Table Grid 8| Table List 1| Table List 2| Table List 3| Table List 4| Table List 5| Table List 6| Table List 7| Table List 8|
  Table 3D effects 1| Table 3D effects 2| Table 3D effects 3| Table Contemporary| Table Elegant| Table Professional| Table Subtle 1| Table Subtle 2| Table Web 1| Table Web 2| Table Web 3| Balloon Text|
  Table Theme| HTML Top of Form| HTML Bottom of Form| No List| Outline List 1| Outline List 2| Outline List 3| Plain Table 1| Plain Table 2| Plain Table 3| Plain Table 4| Plain Table 5|
  Grid Table Light| Grid Table 1 Light| Grid Table 2| Grid Table 3| Grid Table 4| Grid Table 5 Dark| Grid Table 6 Colorful| Grid Table 7 Colorful| Grid Table 1 Light Accent 1| Grid Table 2 Accent 1|
  Grid Table 3 Accent 1| Grid Table 4 Accent 1| Grid Table 5 Dark Accent 1| Grid Table 6 Colorful Accent 1| Grid Table 7 Colorful Accent 1| Grid Table 1 Light Accent 2| Grid Table 2 Accent 2|
  Grid Table 3 Accent 2| Grid Table 4 Accent 2| Grid Table 5 Dark Accent 2| Grid Table 6 Colorful Accent 2| Grid Table 7 Colorful Accent 2| Grid Table 1 Light Accent 3| Grid Table 2 Accent 3|
  Grid Table 3 Accent 3| Grid Table 4 Accent 3| Grid Table 5 Dark Accent 3| Grid Table 6 Colorful Accent 3| Grid Table 7 Colorful Accent 3| Grid Table 1 Light Accent 4| Grid Table 2 Accent 4|
  Grid Table 3 Accent 4| Grid Table 4 Accent 4| Grid Table 5 Dark Accent 4| Grid Table 6 Colorful Accent 4| Grid Table 7 Colorful Accent 4| Grid Table 1 Light Accent 5| Grid Table 2 Accent 5|
  Grid Table 3 Accent 5| Grid Table 4 Accent 5| Grid Table 5 Dark Accent 5| Grid Table 6 Colorful Accent 5| Grid Table 7 Colorful Accent 5| Grid Table 1 Light Accent 6| Grid Table 2 Accent 6|
  Grid Table 3 Accent 6| Grid Table 4 Accent 6| Grid Table 5 Dark Accent 6| Grid Table 6 Colorful Accent 6| Grid Table 7 Colorful Accent 6| List Table 1 Light| List Table 2| List Table 3| List Table 4|
  List Table 5 Dark| List Table 6 Colorful| List Table 7 Colorful| List Table 1 Light Accent 1| List Table 2 Accent 1| List Table 3 Accent 1| List Table 4 Accent 1| List Table 5 Dark Accent 1|
  List Table 6 Colorful Accent 1| List Table 7 Colorful Accent 1| List Table 1 Light Accent 2| List Table 2 Accent 2| List Table 3 Accent 2| List Table 4 Accent 2| List Table 5 Dark Accent 2|
  List Table 6 Colorful Accent 2| List Table 7 Colorful Accent 2| List Table 1 Light Accent 3| List Table 2 Accent 3| List Table 3 Accent 3| List Table 4 Accent 3| List Table 5 Dark Accent 3|
  List Table 6 Colorful Accent 3| List Table 7 Colorful Accent 3| List Table 1 Light Accent 4| List Table 2 Accent 4| List Table 3 Accent 4| List Table 4 Accent 4| List Table 5 Dark Accent 4|
  List Table 6 Colorful Accent 4| List Table 7 Colorful Accent 4| List Table 1 Light Accent 5| List Table 2 Accent 5| List Table 3 Accent 5| List Table 4 Accent 5| List Table 5 Dark Accent 5|
  List Table 6 Colorful Accent 5| List Table 7 Colorful Accent 5| List Table 1 Light Accent 6| List Table 2 Accent 6| List Table 3 Accent 6| List Table 4 Accent 6| List Table 5 Dark Accent 6|
  List Table 6 Colorful Accent 6| List Table 7 Colorful Accent 6| Mention| Smart Hyperlink| Hashtag| Unresolved Mention| Smart Link| Smart Link Error|`;
