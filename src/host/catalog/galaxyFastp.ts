/**
 * Galaxy fastp 工具节点（由 Galaxy tool XML 解析生成，2026-11-12）。
 * 数据来源：tools-iuc fastp.xml 1.4.0+galaxy0，经 engine/adapters/galaxy.py 解析为 46 入 / 7 出。
 * 这是 Galaxy 工具接入画布注册表的第一条；后续工具按同一形状生成。
 */
import type { CatalogSkillItem } from '../../shared/wire.ts'

export const GALAXY_FASTP_ITEM: CatalogSkillItem = {
  id: 'galaxy:fastp',
  name: 'fastp',
  description: "fast all-in-one preprocessing for FASTQ files",
  source: 'galaxy',
  bucket: 'galaxy-qc',
  provider: 'galaxy-tool-xml',
  modelInvocable: false,
  userInvocable: true,
  state: 'available',
  readOnly: true,
  execution: 'static-validation-only',
  runnable: false,
  ports: {
    inputs: [
  {
    "name": "single_paired_selector",
    "type": "enum",
    "required": true,
    "description": "Single-end or paired reads"
  },
  {
    "name": "in1",
    "type": "file",
    "required": true,
    "description": "Input 1 (Input FASTQ file #1) [format: fastqsanger,fastqsanger.gz]"
  },
  {
    "name": "disable_adapter_trimming",
    "type": "bool",
    "required": true,
    "description": "Disable adapter trimming (Adapter trimming is enabled by default. If this option is specified, adapter trimming is disabled.)"
  },
  {
    "name": "adapter_sequence1",
    "type": "string",
    "required": false,
    "description": "Adapter sequence for input 1 (The adapter for read1. For SE data, if not specified, the adapter will be auto-detected. For PE data, this is used if R1/R2 are found not overlapped.)"
  },
  {
    "name": "trim_front1",
    "type": "number",
    "required": false,
    "description": "Trim front for input 1 (Trimming how many bases in front for read1, default is 0.)"
  },
  {
    "name": "trim_tail1",
    "type": "number",
    "required": false,
    "description": "Trim tail for input 1 (Trimming how many bases in tail for read1, default is 0.)"
  },
  {
    "name": "paired_input",
    "type": "file",
    "required": true,
    "description": "Select paired collection(s) [format: fastqsanger,fastqsanger.gz]"
  },
  {
    "name": "merge",
    "type": "enum",
    "required": true,
    "description": "Merge forward and revese reads?"
  },
  {
    "name": "include_unmerged",
    "type": "bool",
    "required": true,
    "description": "Include unmerged outputs into merged output file"
  },
  {
    "name": "adapter_sequence2",
    "type": "string",
    "required": false,
    "description": "Adapter sequence for input 2 (The adapter for read2. For SE data, if not specified, the adapter will be auto-detected. For PE data, this is used if R1/R2 are found not overlapped.)"
  },
  {
    "name": "detect_adapter_for_pe",
    "type": "bool",
    "required": true,
    "description": "Adapter sequence auto-detection for paired-end"
  },
  {
    "name": "trim_front2",
    "type": "number",
    "required": false,
    "description": "Trim front for input 2 (Trimming how many bases in front for read2. If it's not specified, it will follow read1's settings.)"
  },
  {
    "name": "trim_tail2",
    "type": "number",
    "required": false,
    "description": "Trim tail for input 2 (Trimming how many bases in tail for read2. If it's not specified, it will follow read1's settings.)"
  },
  {
    "name": "overrepresentation_analysis",
    "type": "bool",
    "required": true,
    "description": "Enable overrepresented analysis (Enable overrepresented sequence analysis.)"
  },
  {
    "name": "overrepresentation_sampling",
    "type": "number",
    "required": false,
    "description": "Overrepresentation sampling (One in (--overrepresentation_sampling) reads will be computed for overrepresentation analysis (1~10000), smaller is slower, default is 20.)"
  },
  {
    "name": "disable_quality_filtering",
    "type": "bool",
    "required": true,
    "description": "Disable quality filtering (Quality filtering is enabled by default. If this option is specified, quality filtering is disabled.)"
  },
  {
    "name": "qualified_quality_phred",
    "type": "number",
    "required": false,
    "description": "Qualified quality phred (The quality value that a base is qualified. Default 15 means phred quality >=Q15 is qualified.)"
  },
  {
    "name": "unqualified_percent_limit",
    "type": "number",
    "required": false,
    "description": "Unqualified percent limit (How many percents of bases are allowed to be unqualified (0~100). Default 40 means 40%.)"
  },
  {
    "name": "n_base_limit",
    "type": "number",
    "required": false,
    "description": "N base limit (If one read's number of N base is >n_base_limit, then this read/pair is discarded. Default is 5.)"
  },
  {
    "name": "disable_length_filtering",
    "type": "bool",
    "required": true,
    "description": "Disable length filtering (Length filtering is enabled by default. If this option is specified, length filtering is disabled.)"
  },
  {
    "name": "length_required",
    "type": "number",
    "required": false,
    "description": "Length required (Reads shorter than this value will be discarded. Default is 15.)"
  },
  {
    "name": "length_limit",
    "type": "number",
    "required": false,
    "description": "Maximum length (Reads longer than this value will be discarded. Default is 0 and means no limitation.)"
  },
  {
    "name": "enable_low_complexity_filter",
    "type": "bool",
    "required": true,
    "description": "Enable low complexity filter (The complexity is defined as the percentage of base that is different from its next base, default is No)"
  },
  {
    "name": "complexity_threshold",
    "type": "number",
    "required": false,
    "description": "Complexity threshold (Threshold for low complexity filter (0~100). Default is 30, which means 30% complexity is required.)"
  },
  {
    "name": "eval_dups",
    "type": "enum",
    "required": true,
    "description": "Enable duplicated reads analysis (If enabled, calculate and report read duplication statistics. Enabling this is also a prerequisite for optional deduplication of reads. Duplicate detection relies exclusively on exact identity between read sequences (both for SE and PE data). It also increases tool memory requirements and running time moderately. NOTE: the default (no duplication analysis) is different from the command-line tool.)"
  },
  {
    "name": "dedup",
    "type": "bool",
    "required": true,
    "description": "Drop duplicate reads/pairs"
  },
  {
    "name": "trimming_select",
    "type": "enum",
    "required": true,
    "description": "PolyG tail trimming (This feature is enabled for NextSeq/NovaSeq data by default. NextSeq/NovaSeq data is detected by the machine ID in the FASTQ records.)"
  },
  {
    "name": "poly_g_min_len",
    "type": "number",
    "required": false,
    "description": "PolyG minimum length (The minimum length to detect polyG in the read tail. 10 by default.)"
  },
  {
    "name": "polyx_trimming_select",
    "type": "enum",
    "required": true,
    "description": "PolyX tail trimming (Similar to polyG tail trimming. When polyG tail trimming and polyX tail trimming are both enabled, fastp will perform polyG trimming first, then perform polyX trimming. Disabled by default.)"
  },
  {
    "name": "poly_x_min_len",
    "type": "number",
    "required": false,
    "description": "PolyX minimum length (The minimum length to detect polyX in the read tail. 10 by default.)"
  },
  {
    "name": "umi",
    "type": "bool",
    "required": true,
    "description": "Enable unique molecular identifer (Enable unique molecular identifer (UMI) preprocessing.)"
  },
  {
    "name": "umi_loc",
    "type": "string",
    "required": false,
    "description": "UMI location (Specify the location of UMI, can be (index1/index2/read1/read2/per_index/per_read, default is none.)"
  },
  {
    "name": "umi_len",
    "type": "number",
    "required": false,
    "description": "UMI length (If the UMI is in read1/read2, its length should be provided.)"
  },
  {
    "name": "umi_prefix",
    "type": "string",
    "required": false,
    "description": "UMI prefix (If specified, an underline will be used to connect prefix and UMI (i.e. prefix=UMI, UMI=AATTCG, final=UMI_AATTCG). No prefix by default.)"
  },
  {
    "name": "cut_front",
    "type": "enum",
    "required": true,
    "description": "Cut by quality in front (5') (Enable per read cutting by quality in front (5'). (WARNING: this will interfere with deduplication of both PE/SE data if performed with downstream tools.))"
  },
  {
    "name": "cut_front_window_size",
    "type": "number",
    "required": false,
    "description": "Cutting window size for cut front (The size of the sliding window for sliding window trimming.)"
  },
  {
    "name": "cut_front_mean_quality",
    "type": "number",
    "required": false,
    "description": "Cutting mean quality for cut front (The bases in the sliding window with mean quality below cutting_quality will be cut.)"
  },
  {
    "name": "cut_tail",
    "type": "enum",
    "required": true,
    "description": "Cut by quality in tail (3') (Enable per read cutting by quality in tail (3'). (WARNING: this will interfere with deduplication of SE data if performed with downstream tools.))"
  },
  {
    "name": "cut_tail_window_size",
    "type": "number",
    "required": false,
    "description": "Cutting window size for cut tail (The size of the sliding window for sliding window trimming.)"
  },
  {
    "name": "cut_tail_mean_quality",
    "type": "number",
    "required": false,
    "description": "Cutting mean quality for cut tail (The bases in the sliding window with mean quality below cutting_quality will be cut.)"
  },
  {
    "name": "cut_right",
    "type": "enum",
    "required": true,
    "description": "Cut by quality in tail (3') (Move a sliding window from front to tail, if meet one window with mean quality < threshold, drop the bases in the window and the right part, and then stop. (WARNING: this will interfere with deduplication of SE data if performed with downstream tools.))"
  },
  {
    "name": "cut_right_window_size",
    "type": "number",
    "required": false,
    "description": "Cutting window size for cut right (The size of the sliding window for sliding window trimming.)"
  },
  {
    "name": "cut_right_mean_quality",
    "type": "number",
    "required": false,
    "description": "Cutting mean quality for cut right (The bases in the sliding window with mean quality below cutting_quality will be cut.)"
  },
  {
    "name": "correction",
    "type": "bool",
    "required": true,
    "description": "Enable base correction (Enable base correction in overlapped regions (only for PE data), default is disabled.)"
  },
  {
    "name": "report_html",
    "type": "bool",
    "required": true,
    "description": "Output HTML report (fastp provides a QC report for the data Before and After filtering within a single HTML page, which enables comparison of the quality statistics changed by the preprocessing step directly)"
  },
  {
    "name": "report_json",
    "type": "bool",
    "required": true,
    "description": "Output JSON report (The JSON report contains all the data visualized in the HTML report. The format of the JSON report is manually optimized to be easily readable by humans and is compatible with MultiQC)"
  }
],
    outputs: [
  {
    "name": "out1",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: Read 1 output"
  },
  {
    "name": "output_paired_coll",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: Paired-end output"
  },
  {
    "name": "report_html",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: HTML report"
  },
  {
    "name": "report_json",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: JSON report"
  },
  {
    "name": "merged_reads",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: Merged reads"
  },
  {
    "name": "unmerged_out_coll",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: Unmerged filtered"
  },
  {
    "name": "unpaired_out_coll",
    "type": "file",
    "required": true,
    "description": "${tool.name} on ${on_string}: Unmerged unfiltered"
  }
],
  },
}
