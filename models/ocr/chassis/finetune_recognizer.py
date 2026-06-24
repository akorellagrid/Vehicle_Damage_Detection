"""
Fine-tune PaddleOCR recognition model on chassis number crops.
Place your cropped chassis images in:
  training/chassis/train/rec_crops/
  training/chassis/valid/rec_crops/

Each folder needs a labels.txt:
  crop_001.jpg\tMAA6S35CXHM123456
  crop_002.jpg\t1HGCM82633A123456
"""

import os
import subprocess
from pathlib import Path

PADDLE_TRAIN_SCRIPT = "tools/train.py"  # inside PaddlePaddle install
BASE_REC_MODEL = "https://paddleocr.bj.bcebos.com/PP-OCRv4/english/en_PP-OCRv4_rec_train.tar"

REC_CONFIG = """
Global:
  use_gpu: false
  epoch_num: 50
  log_smooth_window: 20
  print_batch_step: 10
  save_model_dir: ./models/chassis/recognizer/rec_model
  save_epoch_step: 10
  eval_batch_step: [0, 200]
  cal_metric_during_train: true
  pretrained_model: ./pretrained/en_PP-OCRv4_rec_train/best_accuracy
  character_dict_path: ppocr/utils/en_dict.txt
  max_text_length: 25
  use_space_char: false

Optimizer:
  name: Adam
  beta1: 0.9
  beta2: 0.999
  lr:
    name: Cosine
    learning_rate: 0.0005
    warmup_epoch: 5
  regularizer:
    name: L2
    factor: 3.0e-05

Architecture:
  model_type: rec
  algorithm: SVTR_LCNet
  Transform:
  Backbone:
    name: MobileNetV1Enhance
    scale: 0.5
    last_conv_stride: [1, 2]
    last_pool_type: avg
  Head:
    name: MultiHead
    head_list:
      - CTCHead:
          Neck:
            name: svtr
            dims: 64
            depth: 2
            hidden_dims: 120
            use_guide: true
          Head:
            fc_decay: 0.00001
      - NRTRHead:
          nrtr_dim: 96
          max_text_length: &max_text_length 25

Loss:
  name: MultiLoss
  loss_config_list:
    - CTCLoss:
    - NRTRLoss:

PostProcess:
  name: CTCLabelDecode

Metric:
  name: RecMetric
  main_indicator: acc
  ignore_space: false

Train:
  dataset:
    name: SimpleDataSet
    data_dir: ./training/chassis/train/rec_crops
    label_file_list:
      - ./training/chassis/train/rec_crops/labels.txt
    transforms:
      - DecodeImage:
          img_mode: BGR
          channel_first: false
      - RecConAug:
          prob: 0.5
          ext_data_num: 2
          image_shape: [48, 320, 3]
          max_text_length: *max_text_length
      - RecAug:
      - MultiLabelEncode:
          gtc_encode: NRTRLabelEncode
      - RecResizeImg:
          image_shape: [3, 48, 320]
      - KeepKeys:
          keep_keys:
            - image
            - label_ctc
            - label_gtc
            - length
            - valid_ratio
  loader:
    shuffle: true
    batch_size_per_card: 128
    drop_last: true
    num_workers: 4

Eval:
  dataset:
    name: SimpleDataSet
    data_dir: ./training/chassis/valid/rec_crops
    label_file_list:
      - ./training/chassis/valid/rec_crops/labels.txt
    transforms:
      - DecodeImage:
          img_mode: BGR
          channel_first: false
      - MultiLabelEncode:
          gtc_encode: NRTRLabelEncode
      - RecResizeImg:
          image_shape: [3, 48, 320]
      - KeepKeys:
          keep_keys:
            - image
            - label_ctc
            - label_gtc
            - length
            - valid_ratio
  loader:
    shuffle: false
    drop_last: false
    batch_size_per_card: 128
    num_workers: 4
"""

def finetune_chassis_recognizer():
    config_path = Path("configs/chassis_rec_train.yaml")
    config_path.write_text(REC_CONFIG)
    print(f"✅ Written PaddleOCR rec config to {config_path}")
    print("Run the following command from your PaddleOCR directory:")
    print(f"\n  python tools/train.py -c {config_path.resolve()}\n")

if __name__ == "__main__":
    finetune_chassis_recognizer()